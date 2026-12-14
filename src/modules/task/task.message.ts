/** @info - User-facing strings. No em dash, no SQL, no stack trace. */
export const NOTE_MAX = 1000;

export const TASK_MESSAGES = {
	TITLE_REQUIRED: "Give the task a title.",
	TITLE_TOO_LONG: "Use 140 characters or fewer for the title.",
	DUE_INVALID: "Choose a due date.",
	PRIORITY_INVALID: "Choose a priority.",
	MODE_INVALID: "Choose Self assigned or Assigned.",
	VIEW_INVALID: "Choose a view.",
	STATUS_INVALID: "Choose To do, Doing or Done.",
	NOTE_TOO_LONG: "Use 1000 characters or fewer for the note.",
	NOTE_WITH_DONE: "A note goes with Done only.",
	FILE_WITH_DONE: "A file goes with Done only.",
	PERSON_REQUIRED: "Choose a person.",
	SAME_PERSON: "Assigned by and Assigned to must be different people.",
	NOT_A_MEMBER: "Choose someone who is an active member of this Workspace.",
	NOT_A_PARTY:
		"You can create a task only when you are the one assigning it or the one it is assigned to.",
	NOT_ASSIGNEE: "Only the person the task is assigned to can move it.",
	CANNOT_DELETE:
		"Only the person who assigned a task, or an Admin, can delete it.",
	DONE_NO_DELETE: "A finished task is kept as a record.",
	VIEW_NOT_ALLOWED: "You cannot open that view of tasks.",
	WORKSPACE_READ_ONLY:
		"This Workspace is read-only, so no task can be changed.",
	NOT_REVIEWER: "Only a reviewer of this report can raise a task from it.",
	NOT_FOUND: "Not found.",
} as const;

export const TASK_CODES = {
	NOT_A_PARTY: "NOT_A_PARTY",
	NOT_ASSIGNEE: "NOT_ASSIGNEE",
	CANNOT_DELETE: "CANNOT_DELETE",
	DONE_NO_DELETE: "DONE_NO_DELETE",
	VIEW_NOT_ALLOWED: "VIEW_NOT_ALLOWED",
	WORKSPACE_READ_ONLY: "WORKSPACE_READ_ONLY",
	NOT_REVIEWER: "NOT_REVIEWER",
} as const;
