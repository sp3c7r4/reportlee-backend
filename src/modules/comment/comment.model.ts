import {
	index,
	integer,
	pgTable,
	timestamp,
	varchar,
} from "drizzle-orm/pg-core";
import { memberships } from "@/modules/membership/membership.model";
import { reports } from "@/modules/report/report.model";

/** @info - Discussion on one report. Soft delete only; the body is stored as typed and shown as text. */
export const reportComments = pgTable(
	"report_comments",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		reportId: integer("report_id")
			.notNull()
			.references(() => reports.id, { onDelete: "cascade" }),
		authorMembershipId: integer("author_membership_id")
			.notNull()
			.references(() => memberships.id, { onDelete: "restrict" }),
		body: varchar("body", { length: 2000 }).notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		deletedAt: timestamp("deleted_at"),
	},
	(table) => [
		index("report_comments_report_created_idx").on(
			table.reportId,
			table.createdAt,
		),
	],
);

export type ReportCommentRow = typeof reportComments.$inferSelect;
