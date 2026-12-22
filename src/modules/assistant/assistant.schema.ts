import { z } from "zod";
import { idString } from "@/helpers/id-schema";

/* @info - The person's own words are the only input. A body may not name a Membership or
 * another Workspace: those come from the token, so a caller cannot ask about somebody else. */

export const draftBodySchema = z.strictObject({
	workspaceId: idString,
	periodId: idString,
	section: z.enum(["accomplishments", "challenges", "plans"]),
	notes: z
		.string()
		.trim()
		.max(2000, "Use 2000 characters or fewer.")
		.default(""),
	tone: z.enum(["plain", "formal"]).default("plain"),
});
export type DraftBody = z.infer<typeof draftBodySchema>;

export const askBodySchema = z.strictObject({
	workspaceId: idString,
	question: z
		.string()
		.trim()
		.min(1, "Ask a question.")
		.max(500, "Use 500 characters or fewer."),
	periodId: idString.optional(),
});
export type AskBody = z.infer<typeof askBodySchema>;
