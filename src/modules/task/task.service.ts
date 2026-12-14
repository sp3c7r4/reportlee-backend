import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb, getReader, type Tx } from "@/db/postgres.db";
import { CodedConflictError, CodedForbiddenError, FieldError } from "@/errors";
import { throwNotFoundError } from "@/helpers/errors";
import { AuditLogService } from "@/modules/audit/audit-log.service";
import { memberships } from "@/modules/membership/membership.model";
import type { Caller } from "@/modules/membership/membership.service";
import { notifyMembership } from "@/modules/notifications/notification-events";
import { ReportAccess } from "@/modules/report/report-access";
import { resolveOrNotFound } from "@/modules/report/scope";
import { spaces } from "@/modules/space/space.model";
import { users } from "@/modules/user/user.model";
import { findWorkspace } from "@/modules/workspace/workspace.repository";
import { NOTE_MAX, TASK_CODES, TASK_MESSAGES } from "./task.message";
import { type TaskRow, tasks } from "./task.model";
import type {
	CreateBody,
	MoveBody,
	ReportTaskBody,
	TaskListQuery,
	TaskView,
} from "./task.schema";

export type TaskDto = {
	id: string;
	workspaceId: string;
	reportId: string | null;
	title: string;
	assigneeMembershipId: string;
	assigneeName: string;
	assignedByMembershipId: string;
	assignedByName: string;
	dueAt: string;
	status: "todo" | "doing" | "done";
	priority: "low" | "medium" | "high" | "critical";
	completionNote: string | null;
	completionFile: { name: string; size: number; type: string } | null;
	completedAt: string | null;
	createdAt: string;
};

/**
 * @info - Mirrors `viewsFor` in the frontend. Any Member may now assign or be assigned a task
 * (tasks-create-and-assign D2), so everyone has `mine` and `by`.
 */
export const VIEWS_FOR: Record<Caller["role"], readonly TaskView[]> = {
	staff: ["mine", "by"],
	head: ["mine", "by", "space"],
	admin: ["mine", "by", "all"],
};

const assignee = alias(memberships, "assignee_m");
const assigner = alias(memberships, "assigner_m");
const assigneeUser = alias(users, "assignee_u");
const assignerUser = alias(users, "assigner_u");

const name = (first: string, last: string | null) =>
	`${first} ${last ?? ""}`.trim();

const selectTasks = (db: Tx) =>
	db
		.select({
			t: tasks,
			aFirst: assigneeUser.firstName,
			aLast: assigneeUser.lastName,
			bFirst: assignerUser.firstName,
			bLast: assignerUser.lastName,
		})
		.from(tasks)
		.innerJoin(assignee, eq(assignee.id, tasks.assigneeMembershipId))
		.innerJoin(assigneeUser, eq(assigneeUser.id, assignee.userId))
		.innerJoin(assigner, eq(assigner.id, tasks.assignedByMembershipId))
		.innerJoin(assignerUser, eq(assignerUser.id, assigner.userId));

type Joined = Awaited<ReturnType<typeof selectTasks>>[number];

const toDto = (r: Joined): TaskDto => ({
	id: String(r.t.id),
	workspaceId: String(r.t.workspaceId),
	reportId: r.t.reportId === null ? null : String(r.t.reportId),
	title: r.t.title,
	assigneeMembershipId: String(r.t.assigneeMembershipId),
	assigneeName: name(r.aFirst, r.aLast),
	assignedByMembershipId: String(r.t.assignedByMembershipId),
	assignedByName: name(r.bFirst, r.bLast),
	dueAt: r.t.dueOn,
	status: r.t.status,
	priority: r.t.priority,
	completionNote: r.t.completionNote,
	completionFile: r.t.completionFile ?? null,
	completedAt: r.t.completedAt ? r.t.completedAt.toISOString() : null,
	createdAt: r.t.createdAt.toISOString(),
});

const refuse = (key: keyof typeof TASK_CODES): never => {
	throw new CodedForbiddenError(TASK_MESSAGES[key], TASK_CODES[key]);
};

/** @info - Plain text only: tags are stripped, so a note can never carry markup. */
const plain = (value: string) => value.replace(/<[^>]*>/g, "").trim();

/**
 * @info - One choke point for who may see or change a task. Every route resolves the caller
 * through the Workspace first, so a stranger gets the same 404 as a missing task.
 */
export class TaskService {
	private static instance: TaskService;
	private readonly audit = AuditLogService.getInstance();
	private readonly access = ReportAccess.getInstance();
	static getInstance() {
		if (!this.instance) this.instance = new TaskService();
		return this.instance;
	}
	private constructor() {}

	list = async (userId: number, query: TaskListQuery): Promise<TaskDto[]> => {
		const caller = await resolveOrNotFound(userId, Number(query.workspaceId));
		if (!VIEWS_FOR[caller.role].includes(query.view)) {
			refuse("VIEW_NOT_ALLOWED");
		}
		const db = getReader();
		const base = and(
			eq(tasks.workspaceId, caller.workspaceId),
			isNull(tasks.deletedAt),
		);
		let who = base;
		if (query.view === "mine")
			who = and(base, eq(tasks.assigneeMembershipId, caller.membershipId));
		if (query.view === "by")
			who = and(base, eq(tasks.assignedByMembershipId, caller.membershipId));
		if (query.view === "space") {
			const headed = await db
				.select({ id: spaces.id })
				.from(spaces)
				.where(eq(spaces.headMembershipId, caller.membershipId));
			if (headed.length === 0) return [];
			const people = await db
				.select({ id: memberships.id })
				.from(memberships)
				.where(
					and(
						eq(memberships.workspaceId, caller.workspaceId),
						inArray(
							memberships.spaceId,
							headed.map((s) => s.id),
						),
					),
				);
			if (people.length === 0) return [];
			who = and(
				base,
				inArray(
					tasks.assigneeMembershipId,
					people.map((p) => p.id),
				),
			);
		}
		const rows = await selectTasks(db)
			.where(who)
			.orderBy(desc(tasks.createdAt), desc(tasks.id));
		return rows.map(toDto);
	};

	/** @info - Both people must be active Members of this Workspace and a live person. */
	private assertActiveMember = async (
		tx: Tx,
		workspaceId: number,
		membershipId: number,
		field: string,
	) => {
		const [row] = await tx
			.select({ id: memberships.id, active: memberships.active })
			.from(memberships)
			.where(
				and(
					eq(memberships.id, membershipId),
					eq(memberships.workspaceId, workspaceId),
				),
			)
			.limit(1);
		if (!row?.active) {
			throw new FieldError({ [field]: TASK_MESSAGES.NOT_A_MEMBER });
		}
	};

	private assertWritable = async (tx: Tx, workspaceId: number) => {
		const workspace = await findWorkspace(tx, workspaceId);
		if (workspace?.readOnly) refuse("WORKSPACE_READ_ONLY");
	};

	create = async (userId: number, body: CreateBody): Promise<TaskDto> => {
		const workspaceId = Number(body.workspaceId);
		const caller = await resolveOrNotFound(userId, workspaceId);

		let assigneeId = caller.membershipId;
		let assignedById = caller.membershipId;
		if (body.mode === "assigned") {
			if (!body.assigneeMembershipId)
				throw new FieldError({
					assigneeMembershipId: TASK_MESSAGES.PERSON_REQUIRED,
				});
			if (!body.assignedByMembershipId)
				throw new FieldError({
					assignedByMembershipId: TASK_MESSAGES.PERSON_REQUIRED,
				});
			assigneeId = Number(body.assigneeMembershipId);
			assignedById = Number(body.assignedByMembershipId);
			if (assigneeId === assignedById)
				throw new FieldError({
					assigneeMembershipId: TASK_MESSAGES.SAME_PERSON,
				});
		}

		const result = await getDb().transaction(async (tx) => {
			await this.assertWritable(tx, workspaceId);
			if (body.mode === "assigned") {
				await this.assertActiveMember(
					tx,
					workspaceId,
					assignedById,
					"assignedByMembershipId",
				);
				await this.assertActiveMember(
					tx,
					workspaceId,
					assigneeId,
					"assigneeMembershipId",
				);
				/* @info - The server's rule, whatever the pickers showed: only a party may create. */
				if (
					caller.membershipId !== assigneeId &&
					caller.membershipId !== assignedById
				) {
					refuse("NOT_A_PARTY");
				}
			}
			const row = await this.insert(tx, {
				workspaceId,
				reportId: null,
				title: body.title,
				assigneeId,
				assignedById,
				dueAt: body.dueAt,
				priority: body.priority,
			});
			await this.audit.record(tx, {
				workspaceId,
				actorMembershipId: caller.membershipId,
				action: "task.created",
				target: `task:${row.id}`,
				summary: `Task ${row.id} created, mode ${body.mode}`,
			});
			return row;
		});

		await this.notifyCreated(caller, result.id, assigneeId, assignedById);
		return this.one(result.id);
	};

	/** @info - A reviewer raises a follow-up from a report. The author is the default assignee. */
	createFromReport = async (
		userId: number,
		reportId: number,
		body: ReportTaskBody,
	): Promise<TaskDto> => {
		const result = await getDb().transaction(async (tx) => {
			const { report, caller, relation } = await this.access.assertRead(
				tx,
				userId,
				reportId,
			);
			if (relation !== "reviewer") refuse("NOT_REVIEWER");
			await this.assertWritable(tx, caller.workspaceId);
			const assigneeId = body.assigneeMembershipId
				? Number(body.assigneeMembershipId)
				: report.authorMembershipId;
			await this.assertActiveMember(
				tx,
				caller.workspaceId,
				assigneeId,
				"assigneeMembershipId",
			);
			const row = await this.insert(tx, {
				workspaceId: caller.workspaceId,
				reportId,
				title: body.title,
				assigneeId,
				assignedById: caller.membershipId,
				dueAt: body.dueAt,
				priority: body.priority,
			});
			await this.audit.record(tx, {
				workspaceId: caller.workspaceId,
				actorMembershipId: caller.membershipId,
				action: "task.created",
				target: `task:${row.id}`,
				summary: `Task ${row.id} raised from report ${reportId}`,
			});
			return { row, caller, assigneeId };
		});
		await this.notifyCreated(
			result.caller,
			result.row.id,
			result.assigneeId,
			result.caller.membershipId,
		);
		return this.one(result.row.id);
	};

	private insert = async (
		tx: Tx,
		v: {
			workspaceId: number;
			reportId: number | null;
			title: string;
			assigneeId: number;
			assignedById: number;
			dueAt: string;
			priority: TaskRow["priority"];
		},
	) => {
		const [row] = await tx
			.insert(tasks)
			.values({
				workspaceId: v.workspaceId,
				reportId: v.reportId,
				title: v.title,
				assigneeMembershipId: v.assigneeId,
				assignedByMembershipId: v.assignedById,
				dueOn: v.dueAt,
				priority: v.priority,
			})
			.returning();
		if (!row) throw new Error("task not stored");
		return row;
	};

	/** @info - After commit. A missed notice never undoes the task. */
	private notifyCreated = async (
		caller: Caller,
		taskId: number,
		assigneeId: number,
		assignedById: number,
	) => {
		const payload = {
			kind: "task.assigned" as const,
			category: "tasks" as const,
			href: "/dashboard/tasks",
			workspaceId: caller.workspaceId,
		};
		if (assigneeId !== caller.membershipId) {
			await notifyMembership(assigneeId, {
				...payload,
				title: "A task was assigned to you",
				message: "Open Tasks to see it.",
			});
		} else if (assignedById !== caller.membershipId) {
			await notifyMembership(assignedById, {
				...payload,
				title: "A task was recorded as assigned by you",
				message: "Open Tasks to see it.",
			});
		}
		void taskId;
	};

	private one = async (id: number): Promise<TaskDto> => {
		/* @info - Read on the writer: a replica could still be behind the commit just made. */
		const [row] = await getDb().transaction((tx) =>
			selectTasks(tx).where(eq(tasks.id, id)),
		);
		if (!row) return throwNotFoundError(TASK_MESSAGES.NOT_FOUND);
		return toDto(row);
	};

	/** @info - Only the assignee moves a task. Done sets the note and the file, any other status clears them. */
	move = async (
		userId: number,
		taskId: number,
		body: MoveBody,
		now: Date,
	): Promise<TaskDto> => {
		await getDb().transaction(async (tx) => {
			const [task] = await tx
				.select()
				.from(tasks)
				.where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt)))
				.for("update");
			if (!task) return throwNotFoundError(TASK_MESSAGES.NOT_FOUND);
			const caller = await resolveOrNotFound(userId, task.workspaceId);
			if (task.assigneeMembershipId !== caller.membershipId) {
				refuse("NOT_ASSIGNEE");
			}
			const done = body.status === "done";
			let note: string | null = null;
			if (done && body.completionNote !== undefined) {
				note = plain(body.completionNote);
				if (note.length > NOTE_MAX)
					throw new FieldError({ completionNote: TASK_MESSAGES.NOTE_TOO_LONG });
				if (note === "") note = null;
			}
			await tx
				.update(tasks)
				.set({
					status: body.status,
					completedAt: done ? (task.completedAt ?? now) : null,
					completionNote: done ? note : null,
					completionFile: done ? (body.completionFile ?? null) : null,
					updatedAt: now,
				})
				.where(eq(tasks.id, task.id));
			await this.audit.record(tx, {
				workspaceId: task.workspaceId,
				actorMembershipId: caller.membershipId,
				action: "task.moved",
				target: `task:${task.id}`,
				summary: `Task ${task.id} ${task.status} to ${body.status}`,
			});
		});
		return this.one(taskId);
	};

	/** @info - The assigner or an Admin deletes, and a finished task is kept as a record (409). */
	remove = async (userId: number, taskId: number): Promise<{ id: string }> => {
		await getDb().transaction(async (tx) => {
			const [task] = await tx
				.select()
				.from(tasks)
				.where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt)))
				.for("update");
			if (!task) return throwNotFoundError(TASK_MESSAGES.NOT_FOUND);
			const caller = await resolveOrNotFound(userId, task.workspaceId);
			if (
				task.assignedByMembershipId !== caller.membershipId &&
				caller.role !== "admin"
			) {
				refuse("CANNOT_DELETE");
			}
			if (task.status === "done") {
				throw new CodedConflictError(
					TASK_MESSAGES.DONE_NO_DELETE,
					TASK_CODES.DONE_NO_DELETE,
				);
			}
			await tx
				.update(tasks)
				.set({ deletedAt: new Date() })
				.where(eq(tasks.id, task.id));
			await this.audit.record(tx, {
				workspaceId: task.workspaceId,
				actorMembershipId: caller.membershipId,
				action: "task.deleted",
				target: `task:${task.id}`,
				summary: `Task ${task.id} deleted`,
			});
		});
		return { id: String(taskId) };
	};
}
