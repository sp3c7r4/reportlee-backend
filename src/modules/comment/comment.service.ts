import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb, getReader } from "@/db/postgres.db";
import { CodedForbiddenError } from "@/errors";
import { memberships } from "@/modules/membership/membership.model";
import {
	notifyMembership,
	notifyReviewers,
} from "@/modules/notifications/notification-events";
import { ReportAccess } from "@/modules/report/report-access";
import { users } from "@/modules/user/user.model";
import { findWorkspace } from "@/modules/workspace/workspace.repository";
import { COMMENT_CODES, COMMENT_MESSAGES } from "./comment.message";
import { reportComments } from "./comment.model";

export type CommentDto = {
	id: string;
	reportId: string;
	authorMembershipId: string;
	authorName: string;
	body: string;
	createdAt: string;
};

const refuse = (key: keyof typeof COMMENT_CODES): never => {
	throw new CodedForbiddenError(COMMENT_MESSAGES[key], COMMENT_CODES[key]);
};

const selectComments = (tx: ReturnType<typeof getReader>, reportId: number) =>
	tx
		.select({
			id: reportComments.id,
			reportId: reportComments.reportId,
			authorMembershipId: reportComments.authorMembershipId,
			body: reportComments.body,
			createdAt: reportComments.createdAt,
			firstName: users.firstName,
			lastName: users.lastName,
		})
		.from(reportComments)
		.innerJoin(
			memberships,
			eq(memberships.id, reportComments.authorMembershipId),
		)
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(
			and(
				eq(reportComments.reportId, reportId),
				isNull(reportComments.deletedAt),
			),
		)
		.orderBy(asc(reportComments.createdAt), asc(reportComments.id));

type Row = Awaited<ReturnType<typeof selectComments>>[number];

const toDto = (r: Row): CommentDto => ({
	id: String(r.id),
	reportId: String(r.reportId),
	authorMembershipId: String(r.authorMembershipId),
	authorName: `${r.firstName} ${r.lastName ?? ""}`.trim(),
	body: r.body,
	createdAt: r.createdAt.toISOString(),
});

/**
 * @info - One choke point for who may read or write a thread: ReportAccess. Whoever can read the
 * report reads its comments. Only the author and the reviewers write: a reviewer starts the
 * thread and the author replies (the frontend rule, repeated here because the server decides).
 */
export class CommentService {
	private static instance: CommentService;
	private readonly access = ReportAccess.getInstance();
	static getInstance() {
		if (!this.instance) this.instance = new CommentService();
		return this.instance;
	}
	private constructor() {}

	list = async (userId: number, reportId: number): Promise<CommentDto[]> => {
		const db = getReader();
		await this.access.assertRead(db, userId, reportId);
		return (await selectComments(db, reportId)).map(toDto);
	};

	post = async (
		userId: number,
		reportId: number,
		body: string,
	): Promise<CommentDto> => {
		const result = await getDb().transaction(async (tx) => {
			const { report, caller, relation } = await this.access.assertRead(
				tx,
				userId,
				reportId,
			);
			if (relation === "none") return refuse("NOT_PARTICIPANT");
			const workspace = await findWorkspace(tx, caller.workspaceId);
			if (workspace?.readOnly) return refuse("WORKSPACE_READ_ONLY");
			if (relation === "author") {
				const others = (await selectComments(tx, reportId)).some(
					(c) => c.authorMembershipId !== caller.membershipId,
				);
				if (!others) return refuse("REVIEWER_STARTS");
			}
			const [row] = await tx
				.insert(reportComments)
				.values({ reportId, authorMembershipId: caller.membershipId, body })
				.returning({ id: reportComments.id });
			const saved = (await selectComments(tx, reportId)).find(
				(c) => c.id === row?.id,
			);
			if (!saved) throw new Error("comment not stored");
			return { dto: toDto(saved), report, caller, relation };
		});

		/* @info - After commit. The other side is told; a failed notice never undoes the comment. */
		const payload = {
			kind: "comment.posted" as const,
			category: "comments" as const,
			title: "New comment on a report",
			message: "A comment was added to a report you are part of.",
			href: `/dashboard/reports/${reportId}`,
			workspaceId: result.caller.workspaceId,
		};
		if (result.relation === "reviewer") {
			await notifyMembership(result.report.authorMembershipId, payload);
		} else {
			await notifyReviewers({
				workspaceId: result.caller.workspaceId,
				spaceId: result.report.spaceId,
				authorMembershipId: result.caller.membershipId,
				payload,
			});
		}
		return result.dto;
	};
}
