import { z } from "zod";
import { idString } from "@/helpers/id-schema";
import { NOTE_MAX, TASK_MESSAGES } from "./task.message";

export const VIEWS = ["mine", "by", "space", "all"] as const;
export type TaskView = (typeof VIEWS)[number];

export const listQuerySchema = z.object({
	workspaceId: idString,
	view: z.enum(VIEWS, TASK_MESSAGES.VIEW_INVALID),
});
export type TaskListQuery = z.infer<typeof listQuerySchema>;

export const taskIdParamSchema = z.object({ id: idString });

const dueOn = z
	.string(TASK_MESSAGES.DUE_INVALID)
	.regex(/^\d{4}-\d{2}-\d{2}$/, TASK_MESSAGES.DUE_INVALID)
	.refine(
		(v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)),
		TASK_MESSAGES.DUE_INVALID,
	);

const title = z
	.string(TASK_MESSAGES.TITLE_REQUIRED)
	.trim()
	.min(1, TASK_MESSAGES.TITLE_REQUIRED)
	.max(140, TASK_MESSAGES.TITLE_TOO_LONG);

const priority = z
	.enum(["low", "medium", "high", "critical"], TASK_MESSAGES.PRIORITY_INVALID)
	.default("medium");

/** @info - `self` ignores both ids and uses the caller. `assigned` needs both. */
export const createBodySchema = z.object({
	workspaceId: idString,
	mode: z.enum(["self", "assigned"], TASK_MESSAGES.MODE_INVALID),
	title,
	dueAt: dueOn,
	priority,
	assignedByMembershipId: idString.optional(),
	assigneeMembershipId: idString.optional(),
});
export type CreateBody = z.infer<typeof createBodySchema>;

/** @info - From a report: the reviewer assigns, the author is the default assignee. */
export const reportTaskBodySchema = z.object({
	title,
	dueAt: dueOn,
	priority,
	assigneeMembershipId: idString.optional(),
});
export type ReportTaskBody = z.infer<typeof reportTaskBodySchema>;

export const moveBodySchema = z
	.object({
		status: z.enum(["todo", "doing", "done"], TASK_MESSAGES.STATUS_INVALID),
		completionNote: z
			.string(TASK_MESSAGES.NOTE_TOO_LONG)
			.max(NOTE_MAX, TASK_MESSAGES.NOTE_TOO_LONG)
			.optional(),
		completionFile: z
			.object({
				name: z.string().min(1).max(255),
				size: z.number().int().min(0).max(1073741824),
				type: z.string().min(1).max(100),
			})
			.optional(),
	})
	.superRefine((value, ctx) => {
		if (value.status === "done") return;
		if (value.completionNote !== undefined)
			ctx.addIssue({
				code: "custom",
				path: ["completionNote"],
				message: TASK_MESSAGES.NOTE_WITH_DONE,
			});
		if (value.completionFile !== undefined)
			ctx.addIssue({
				code: "custom",
				path: ["completionFile"],
				message: TASK_MESSAGES.FILE_WITH_DONE,
			});
	});
export type MoveBody = z.infer<typeof moveBodySchema>;
