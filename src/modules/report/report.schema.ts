import { z } from "zod";
import { idString } from "@/helpers/id-schema";
import { rejectUnknownKeys } from "@/modules/schedule/schedule.schema";
import { REPORT_MESSAGES } from "./report.message";
import { MAX_RAW_HTML } from "./report-sanitizer";

const section = z
	.string("Enter text.")
	.max(MAX_RAW_HTML, REPORT_MESSAGES.RAW_TOO_LONG)
	.optional();

/* @info - Loose items: the frontend sends `unit` on a KPI row and `uploaded` on an attachment, and
 * the server ignores both (D13, D14). */
const kpiRow = z.looseObject({
	name: z.string("Enter a name.").min(1, "Enter a name.").max(80),
	value: z
		.number("Enter a number.")
		.refine((n) => Number.isFinite(n) && Math.abs(n) <= 1e12, "Enter a number.")
		.nullable(),
});
const attachment = z.looseObject({
	name: z.string().min(1).max(255),
	size: z.number().int().min(0).max(104857600),
	type: z.string().max(100),
	key: z.string().max(300).optional(),
});
const finite = z.number().refine(Number.isFinite, "Enter a number.");
const location = z
	.object({
		latitude: finite.refine((n) => n >= -90 && n <= 90, "Use -90 to 90."),
		longitude: finite.refine((n) => n >= -180 && n <= 180, "Use -180 to 180."),
		accuracy: finite.refine((n) => n >= 0, "Use 0 or more."),
	})
	.nullable()
	.optional();

const contentShape = {
	accomplishments: section,
	challenges: section,
	plans: section,
	kpis: z.array(kpiRow).max(30, "Use 30 KPI rows or fewer.").optional(),
	attachments: z
		.array(attachment)
		.max(10, "Use 10 attachments or fewer.")
		.optional(),
	taggedMembershipIds: z
		.array(idString)
		.max(5, REPORT_MESSAGES.TAGS_INVALID)
		.refine(
			(ids) => new Set(ids).size === ids.length,
			REPORT_MESSAGES.TAGS_INVALID,
		)
		.optional(),
	location,
};
const CONTENT_KEYS = Object.keys(contentShape);

export const draftBodySchema = z
	.looseObject({ periodId: idString, ...contentShape })
	.superRefine(
		rejectUnknownKeys(
			["periodId", ...CONTENT_KEYS],
			REPORT_MESSAGES.UNKNOWN_FIELD,
		),
	);
/* @info - Typed from a plain object: a loose object's index signature would hide the known keys. */
const contentObject = z.object(contentShape);
export type ContentBody = z.infer<typeof contentObject>;
export type DraftBody = ContentBody & { periodId: string };

/* @info - An empty edit is keyed `message`, so the frontend shows it as a plain message. */
export const editBodySchema = z
	.looseObject(contentShape)
	.superRefine((value, ctx) => {
		rejectUnknownKeys(CONTENT_KEYS, REPORT_MESSAGES.UNKNOWN_FIELD)(value, ctx);
		if (Object.keys(value).length === 0) {
			ctx.addIssue({
				code: "custom",
				path: ["message"],
				message: REPORT_MESSAGES.NOTHING_TO_UPDATE,
			});
		}
	});
export type EditBody = ContentBody;

export const presignBodySchema = z.object({
	filename: z.string("Enter a file name.").min(1).max(255),
	contentType: z.string().min(1).max(100),
	size: z.number().int().min(0).max(104857600, "Videos can be 100 MB at most."),
});
export const downloadQuerySchema = z.object({
	key: z.string().min(1).max(300),
});
export type PresignBody = z.infer<typeof presignBodySchema>;

export const reportIdParamSchema = z.object({ id: idString });

/**
 * @info - A decision is approve, or request changes with a reason. The reason is plain text and
 * is required for a change request, so the author is never left guessing.
 */
export const reviewBodySchema = z
	.object({
		decision: z.enum(
			["approved", "changes_requested"],
			"Choose approve or request changes.",
		),
		comment: z
			.string()
			.trim()
			.max(2000, "Use 2000 characters or fewer.")
			.optional(),
	})
	.superRefine((value, ctx) => {
		if (value.decision === "changes_requested" && !value.comment) {
			ctx.addIssue({
				code: "custom",
				path: ["comment"],
				message: REPORT_MESSAGES.COMMENT_REQUIRED,
			});
		}
	});
export type ReviewBody = z.infer<typeof reviewBodySchema>;
export const draftQuerySchema = z.object({ periodId: idString });
export const listQuerySchema = z.object({
	workspaceId: idString,
	periodId: idString.optional(),
	status: z.enum(["draft"], "Use status=draft or leave it out.").optional(),
	limit: z.coerce.number().int().min(1).max(100).default(50),
	offset: z.coerce.number().int().min(0).default(0),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

/** @info - D5. The review list's paging and filters. `status` is the review status here. */
export const reviewQuerySchema = z.object({
	periodId: idString.optional(),
	status: z.enum(["pending", "approved", "rejected"]).optional(),
	limit: z.coerce.number().int().min(1).max(100).default(50),
	offset: z.coerce.number().int().min(0).default(0),
});
export type ReviewQuery = z.infer<typeof reviewQuerySchema>;
