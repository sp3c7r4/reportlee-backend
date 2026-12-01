import { z } from "zod";
import { idString } from "@/helpers/id-schema";

export const commentParamsSchema = z.object({ id: idString });

/** @info - Trimmed, so a body of spaces is the same as no body. Plain text, never HTML. */
export const commentBodySchema = z.object({
	body: z
		.string("Write something before posting.")
		.trim()
		.min(1, "Write something before posting.")
		.max(2000, "Use 2000 characters or fewer."),
});
export type CommentBody = z.infer<typeof commentBodySchema>;
