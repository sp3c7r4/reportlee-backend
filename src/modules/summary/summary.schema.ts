import { z } from "zod";
import { idString } from "@/helpers/id-schema";

export const summaryListQuerySchema = z.object({
	kind: z.enum(["period", "month"]).default("period"),
	spaceId: idString.optional(),
	cursor: idString.optional(),
	limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type SummaryListQuery = z.infer<typeof summaryListQuerySchema>;
export const summaryParamSchema = z.object({ wsId: idString, id: idString });
