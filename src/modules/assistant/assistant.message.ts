/** @info - User-facing strings. No em dash, no SQL, no provider text, no stack trace. */
export const ASSISTANT_MESSAGES = {
	UNAVAILABLE:
		"The Assistant is unavailable right now. You can still write your Report.",
	NOT_CONFIGURED:
		"The Assistant is not configured on this installation. You can still write your Report.",
	PLAN: "The Assistant is part of the Team plan. Your Workspace is on a lower plan or has AI turned off.",
	BUSY: "You have used the Assistant a lot in the last hour. Try again later.",
	GENERIC: "Something went wrong. Try again.",
} as const;

/** @info - What the model is, and is not, allowed to be. One place, so no route forgets it. */
export const SYSTEM_RULES = [
	"You help a person write their own weekly work report.",
	"You never invent facts, numbers, colleagues or dates.",
	"You only use the notes and reports given to you in this request.",
	"You answer in the person's own plain voice, short sentences, no headings.",
	"You never approve, reject or decide anything: a human does that.",
	"If the notes are too thin, say what is missing instead of filling it in.",
].join(" ");
