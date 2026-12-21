import {
	boolean,
	date,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { reportingPeriods } from "@/modules/schedule/schedule.model";
import { spaces } from "@/modules/space/space.model";
import { workspaces } from "@/modules/workspace/workspace.model";

export interface SummaryCounts {
	expected: number;
	submitted: number;
	late: number;
	missing: number;
}
export interface Blocker {
	reportId: string;
	authorName: string;
	text: string;
}

/** @info - Mirrors 0010_period_summaries.sql. The SQL file is what runs. spaceId null means the whole Workspace. */
export const periodSummaries = pgTable(
	"period_summaries",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		workspaceId: integer("workspace_id")
			.notNull()
			.references(() => workspaces.id),
		spaceId: integer("space_id").references(() => spaces.id),
		kind: text("kind").$type<"period" | "month">().notNull(),
		periodId: integer("period_id").references(() => reportingPeriods.id),
		monthStart: date("month_start", { mode: "string" }),
		status: text("status")
			.$type<"pending" | "ready" | "failed">()
			.default("pending")
			.notNull(),
		counts: jsonb("counts").$type<SummaryCounts>().notNull(),
		missingNames: jsonb("missing_names")
			.$type<string[]>()
			.default([])
			.notNull(),
		blockers: jsonb("blockers").$type<Blocker[]>().default([]).notNull(),
		body: text("body"),
		aiUsed: boolean("ai_used").default(false).notNull(),
		generatedAt: timestamp("generated_at", {
			withTimezone: true,
			mode: "date",
		}),
		createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
			.defaultNow()
			.notNull(),
	},
	(t) => [
		index("period_summaries_list").on(t.workspaceId, t.kind, t.createdAt),
	],
);
export type SummaryRow = typeof periodSummaries.$inferSelect;
