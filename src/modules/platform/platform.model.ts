import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "@/modules/user/user.model";

/* @info - Not `audit_logs`: that table needs a Workspace and a Membership, and a platform action has neither.
 * `action` is text with a union in code so a new action never needs an enum migration. */
export const platformAuditLogs = pgTable(
	"platform_audit_logs",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		actorUserId: integer("actor_user_id").references(() => users.id, {
			onDelete: "set null",
		}),
		attemptedEmailHash: text("attempted_email_hash"),
		action: text("action").notNull(),
		targetType: text("target_type"),
		targetId: text("target_id"),
		ip: text("ip"),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(table) => [index("platform_audit_created_idx").on(table.createdAt.desc())],
);

export type PlatformAuditRow = typeof platformAuditLogs.$inferSelect;
