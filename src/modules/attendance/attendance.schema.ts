import { z } from "zod";
import { idString } from "@/helpers/id-schema";
import { ATTENDANCE_MESSAGES as M } from "./attendance.message";

export const PHOTO_TYPES = {
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
} as const;
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;

export const photoPresignSchema = z.object({
	contentType: z
		.string(M.PHOTO_TYPE)
		.refine((v) => v in PHOTO_TYPES, M.PHOTO_TYPE),
	size: z
		.number(M.PHOTO_TOO_BIG)
		.int()
		.min(1, M.PHOTO_INVALID)
		.max(PHOTO_MAX_BYTES, M.PHOTO_TOO_BIG),
});
export type PhotoPresignBody = z.infer<typeof photoPresignSchema>;

const location = z.strictObject({
	latitude: z
		.number(M.LAT_INVALID)
		.min(-90, M.LAT_INVALID)
		.max(90, M.LAT_INVALID),
	longitude: z
		.number(M.LAT_INVALID)
		.min(-180, M.LAT_INVALID)
		.max(180, M.LAT_INVALID),
	accuracy: z
		.number(M.LAT_INVALID)
		.min(0, M.LAT_INVALID)
		.max(100_000, M.LAT_INVALID),
});
export type LocationBody = z.infer<typeof location>;

/** @info - No time and no Space: the server stamps the time and the Space is the caller's own. */
export const checkBodySchema = z.strictObject({
	photoKey: z
		.string(M.PHOTO_REQUIRED)
		.min(1, M.PHOTO_REQUIRED)
		.max(300, M.PHOTO_INVALID),
	/* @info - Required: a check in or out without a place is refused. A weak reading is still flagged, not refused. */
	location: location,
});
export type CheckBody = z.infer<typeof checkBodySchema>;

const day = z
	.string(M.DATE_INVALID)
	.regex(/^\d{4}-\d{2}-\d{2}$/, M.DATE_INVALID)
	.refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), M.DATE_INVALID);

export const listQuerySchema = z
	.object({
		spaceId: idString.optional(),
		from: day.optional(),
		to: day.optional(),
		cursor: idString.optional(),
		limit: z.coerce.number().int().min(1).max(100).default(50),
	})
	.superRefine((v, ctx) => {
		if (v.from && v.to && v.from > v.to)
			ctx.addIssue({ code: "custom", path: ["to"], message: M.RANGE_INVALID });
	});
export type ListQuery = z.infer<typeof listQuerySchema>;

const moment = z.iso.datetime({ offset: true, error: M.TIME_INVALID });

/** @info - Times only. A photo or a place is evidence and is never edited. */
export const correctionBodySchema = z
	.strictObject({
		checkInAt: moment.optional(),
		checkOutAt: moment.optional(),
		reason: z
			.string(M.REASON_REQUIRED)
			.trim()
			.min(5, M.REASON_REQUIRED)
			.max(500, M.REASON_TOO_LONG),
	})
	.superRefine((v, ctx) => {
		if (!v.checkInAt && !v.checkOutAt)
			ctx.addIssue({
				code: "custom",
				path: ["checkInAt"],
				message: M.TIME_REQUIRED,
			});
	});
export type CorrectionBody = z.infer<typeof correctionBodySchema>;

export const recordParamSchema = z.object({ wsId: idString, id: idString });
export const photoQuerySchema = z.object({
	side: z.enum(["in", "out"], "Choose in or out."),
});
export type PhotoQuery = z.infer<typeof photoQuerySchema>;
