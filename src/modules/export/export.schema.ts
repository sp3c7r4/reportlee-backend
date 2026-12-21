import { z } from "zod";

const day = z
	.string("Choose a date.")
	.regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.")
	.refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "Choose a date.");

export const exportBodySchema = z
	.object({
		kind: z
			.enum(
				["reports", "audit", "attendance", "orders", "deliveries", "stock"],
				"Choose what to export.",
			)
			.default("reports"),
		format: z.enum(["csv", "json"], "Choose CSV or JSON."),
		from: day,
		to: day,
	})
	.superRefine((v, ctx) => {
		if (v.from > v.to)
			ctx.addIssue({
				code: "custom",
				path: ["to"],
				message: "The end date must not be before the start date.",
			});
	});
export type ExportBody = z.infer<typeof exportBodySchema>;

export const exportParamsSchema = z.object({
	wsId: z.string().regex(/^[1-9][0-9]{0,9}$/, "Invalid id."),
	exportId: z.string().regex(/^ex_[A-Za-z0-9]{6,32}$/, "Invalid id."),
});
