import { and, eq, gte, isNull, lt, ne, or } from "drizzle-orm";
import type { Tx } from "@/db/postgres.db";
import { memberships } from "@/modules/membership/membership.model";
import { users } from "@/modules/user/user.model";
import { tasks } from "./task.model";
import type { ReportTaskSnapshot } from "./task.types";

/**
 * @info - report-includes-tasks D2: the author's tasks that are not Done, plus those finished
 * inside the reporting period. Older Done tasks are history. Read in the submit transaction so
 * what is frozen is what the author held at that moment.
 */
export const snapshotTasksFor = async (
	tx: Tx,
	membershipId: number,
	workspaceId: number,
	period: { startsAt: Date; endsAt: Date },
): Promise<ReportTaskSnapshot[]> => {
	const rows = await tx
		.select({
			id: tasks.id,
			title: tasks.title,
			status: tasks.status,
			priority: tasks.priority,
			dueOn: tasks.dueOn,
			first: users.firstName,
			last: users.lastName,
		})
		.from(tasks)
		.innerJoin(memberships, eq(memberships.id, tasks.assignedByMembershipId))
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(
			and(
				eq(tasks.workspaceId, workspaceId),
				eq(tasks.assigneeMembershipId, membershipId),
				isNull(tasks.deletedAt),
				or(
					ne(tasks.status, "done"),
					and(
						gte(tasks.completedAt, period.startsAt),
						lt(tasks.completedAt, period.endsAt),
					),
				),
			),
		)
		.orderBy(tasks.dueOn, tasks.id);
	return rows.map((r) => ({
		id: String(r.id),
		title: r.title,
		status: r.status,
		priority: r.priority,
		dueAt: r.dueOn,
		assignedByName: `${r.first} ${r.last ?? ""}`.trim(),
	}));
};
