import {
	date,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	text,
	timestamp,
	varchar,
} from "drizzle-orm/pg-core";
import { memberships } from "@/modules/membership/membership.model";
import { reports } from "@/modules/report/report.model";
import { workspaces } from "@/modules/workspace/workspace.model";

export const taskStatus = pgEnum("task_status", ["todo", "doing", "done"]);
export const taskPriority = pgEnum("task_priority", [
	"low",
	"medium",
	"high",
	"critical",
]);
export type TaskStatus = (typeof taskStatus.enumValues)[number];
export type TaskPriority = (typeof taskPriority.enumValues)[number];

export interface TaskCompletionFile {
	name: string;
	size: number;
	type: string;
}

const instant = (name: string) =>
	timestamp(name, { withTimezone: true, mode: "date" });

/**
 * @info - Mirrors 0003_review.sql (the table) and 0005_tasks_personal.sql (nullable report_id,
 * deleted_at). The SQL files are what run. A task with no report is a personal one (D1).
 */
export const tasks = pgTable(
	"tasks",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		workspaceId: integer("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		reportId: integer("report_id").references(() => reports.id, {
			onDelete: "cascade",
		}),
		commentId: integer("comment_id"),
		title: varchar("title", { length: 200 }).notNull(),
		assigneeMembershipId: integer("assignee_membership_id")
			.notNull()
			.references(() => memberships.id, { onDelete: "restrict" }),
		assignedByMembershipId: integer("assigned_by_membership_id")
			.notNull()
			.references(() => memberships.id, { onDelete: "restrict" }),
		dueOn: date("due_on", { mode: "string" }).notNull(),
		status: taskStatus("status").default("todo").notNull(),
		priority: taskPriority("priority").notNull(),
		completionNote: text("completion_note"),
		completionFile: jsonb("completion_file").$type<TaskCompletionFile>(),
		completedAt: instant("completed_at"),
		createdAt: instant("created_at").defaultNow().notNull(),
		updatedAt: instant("updated_at").defaultNow().notNull(),
		deletedAt: timestamp("deleted_at"),
	},
	(table) => [
		index("tasks_assignee_status_idx").on(
			table.assigneeMembershipId,
			table.status,
		),
		index("tasks_ws_assigner_idx").on(
			table.workspaceId,
			table.assignedByMembershipId,
		),
		index("tasks_report_idx").on(table.reportId),
	],
);

export type TaskRow = typeof tasks.$inferSelect;
