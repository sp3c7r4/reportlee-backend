import { desc, eq } from "drizzle-orm";
import type { Tx } from "@/db/postgres.db";
import { memberships } from "@/modules/membership/membership.model";
import { users } from "@/modules/user/user.model";
import { audit_logs, type NewAuditLog } from "./audit-log.model";

/** @info - Insert and list only. No update, no delete: the trail must not be editable. */
export const insertAuditLog = async (tx: Tx, values: NewAuditLog) => {
	await tx.insert(audit_logs).values(values);
};

export const listAuditLogs = async (tx: Tx, workspaceId: number, limit = 100) =>
	tx
		.select()
		.from(audit_logs)
		.where(eq(audit_logs.workspaceId, workspaceId))
		.orderBy(desc(audit_logs.createdAt))
		.limit(limit);

/** @info - The rows the Admin's audit screen draws: who did it, named from the Membership, newest first. */
export const listAuditEntries = async (
	tx: Tx,
	workspaceId: number,
	options: { limit: number; offset: number },
) =>
	tx
		.select({
			id: audit_logs.id,
			action: audit_logs.action,
			target: audit_logs.target,
			summary: audit_logs.summary,
			createdAt: audit_logs.createdAt,
			actorMembershipId: audit_logs.actorMembershipId,
			firstName: users.firstName,
			lastName: users.lastName,
		})
		.from(audit_logs)
		.leftJoin(memberships, eq(memberships.id, audit_logs.actorMembershipId))
		.leftJoin(users, eq(users.id, memberships.userId))
		.where(eq(audit_logs.workspaceId, workspaceId))
		.orderBy(desc(audit_logs.createdAt), desc(audit_logs.id))
		.limit(options.limit)
		.offset(options.offset);
