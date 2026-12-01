/** @info - User-facing strings. No em dash, no SQL, no stack trace. */
export const COMMENT_MESSAGES = {
	NOT_PARTICIPANT:
		"Only the author and the reviewers of this report can comment.",
	REVIEWER_STARTS: "Only a reviewer starts a thread. You can reply to one.",
	WORKSPACE_READ_ONLY:
		"This Workspace is read-only, so no comment can be added.",
} as const;

export const COMMENT_CODES = {
	NOT_PARTICIPANT: "NOT_PARTICIPANT",
	REVIEWER_STARTS: "REVIEWER_STARTS",
	WORKSPACE_READ_ONLY: "WORKSPACE_READ_ONLY",
} as const;
