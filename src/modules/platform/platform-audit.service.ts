import { createHash } from "node:crypto";
import { desc, eq, lt } from "drizzle-orm";
import { getDb, getReader } from "@/db/postgres.db";
import { users } from "@/modules/user/user.model";
import { platformAuditLogs } from "./platform.model";

export type PlatformAuditAction =
	| "admin.signin"
	| "admin.signin_failed"
	| "admin.signout"
	| "admin.denied"
	| "operator.granted"
	| "operator.revoked"
	| `blog.${string}`;

export interface PlatformAuditInput {
	action: PlatformAuditAction;
	actorUserId?: number | null;
	/** @info - Hashed before it is stored: a failed attempt must not leave a typed email in the table. */
	attemptedEmail?: string;
	targetType?: string;
	targetId?: string | number;
	ip?: string;
}

export const hashEmail = (email: string) =>
	createHash("sha256").update(email.trim().toLowerCase()).digest("hex");

/** @info - Append only. There is no update or delete anywhere in this module. */
export const recordPlatformAudit = async (input: PlatformAuditInput) => {
	await getDb()
		.insert(platformAuditLogs)
		.values({
			action: input.action,
			actorUserId: input.actorUserId ?? null,
			attemptedEmailHash: input.attemptedEmail
				? hashEmail(input.attemptedEmail)
				: null,
			targetType: input.targetType ?? null,
			targetId: input.targetId === undefined ? null : String(input.targetId),
			ip: input.ip ?? null,
		});
};

export const PAGE = 50;

/** @info - Newest first, paged by the last id seen. */
export const listPlatformAudit = async (cursor?: number, limit = PAGE) => {
	const rows = await getReader()
		.select({
			id: platformAuditLogs.id,
			action: platformAuditLogs.action,
			actorName: users.firstName,
			actorLast: users.lastName,
			targetType: platformAuditLogs.targetType,
			targetId: platformAuditLogs.targetId,
			ip: platformAuditLogs.ip,
			createdAt: platformAuditLogs.createdAt,
		})
		.from(platformAuditLogs)
		.leftJoin(users, eq(users.id, platformAuditLogs.actorUserId))
		.where(cursor ? lt(platformAuditLogs.id, cursor) : undefined)
		.orderBy(desc(platformAuditLogs.id))
		.limit(limit + 1);
	const page = rows.slice(0, limit);
	return {
		items: page.map((r) => ({
			id: String(r.id),
			action: r.action,
			actorName: r.actorName
				? `${r.actorName} ${r.actorLast ?? ""}`.trim()
				: null,
			target: r.targetType ? `${r.targetType}:${r.targetId ?? ""}` : null,
			ip: r.ip,
			createdAt: r.createdAt.toISOString(),
		})),
		nextCursor: rows.length > limit ? String(page[page.length - 1]?.id) : null,
	};
};
