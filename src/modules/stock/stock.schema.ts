import { z } from "zod";
import { idString } from "@/helpers/id-schema";
import { STOCK_MESSAGES as M } from "./stock.message";

const qtyText = (message: string, signed: boolean) =>
	z
		.union([z.string(), z.number()], message)
		.transform((v) => String(v).trim())
		.refine(
			(v) =>
				(signed ? /^-?\d{1,7}(\.\d{1,3})?$/ : /^\d{1,7}(\.\d{1,3})?$/).test(v),
			message,
		)
		.refine((v) => Number(v) !== 0 && (signed || Number(v) > 0), message);
export const quantity = qtyText(M.QTY, false);
export const signedQuantity = qtyText(M.QTY_SIGNED, true);

const text = (min: number, max: number, message: string) =>
	z.string(message).trim().min(min, message).max(max, message);
const note = z.string().trim().max(1000, M.NOTE).optional();
const spaceId = idString.optional();

export const materialBodySchema = z.strictObject({
	name: text(2, 80, M.NAME),
	unit: text(1, 16, M.UNIT),
	sku: z.string().trim().max(40).optional(),
});
export const materialPatchSchema = materialBodySchema.partial();

export const supplierBodySchema = z.strictObject({
	name: text(2, 80, M.NAME),
	email: z.email(M.EMAIL).max(200).optional(),
	phone: z.string().trim().max(30).optional(),
});
export const supplierPatchSchema = supplierBodySchema.partial();

/* @info - strictObject: a line with a `unitPrice` or any other key is a 400, and nothing is stored (AC7). */
const line = z.strictObject({ materialId: idString, quantity });
/* @info - One line per material: two lines for the same material would each be credited by a single delivery line. */
const lines = z
	.array(line, M.LINES)
	.min(1, M.LINES)
	.max(50, M.LINES)
	.refine(
		(rows) => new Set(rows.map((l) => l.materialId)).size === rows.length,
		M.LINES_DUPLICATE,
	);

export const useBodySchema = z.strictObject({
	spaceId,
	materialId: idString,
	quantity,
	note,
});
export const adjustBodySchema = z.strictObject({
	spaceId,
	materialId: idString,
	quantity: signedQuantity,
	reason: text(2, 500, M.REASON),
});
export const stockQuerySchema = z.object({ spaceId });

export const deliveryBodySchema = z.strictObject({
	spaceId,
	supplierId: idString,
	/* @info - No control characters: the reference goes into an email subject. */
	ref: z
		.string()
		.trim()
		.max(80)
		.refine((v) => !/[\u0000-\u001f\u007f]/.test(v), M.REF)
		.optional(),
	orderId: idString.optional(),
	lines,
	photoKeys: z
		.array(z.string().max(300), M.PHOTOS)
		.max(5, M.PHOTOS)
		.default([]),
	note,
});
export const deliveryPatchSchema = deliveryBodySchema.partial();
export const reasonBodySchema = z.strictObject({
	reason: text(2, 500, M.REASON),
});
export const photoPresignSchema = z.strictObject({
	contentType: z
		.string(M.PHOTO_TYPE)
		.refine(
			(v) => ["image/jpeg", "image/png", "image/webp"].includes(v),
			M.PHOTO_TYPE,
		),
	size: z
		.number(M.PHOTO_TOO_BIG)
		.int()
		.min(1)
		.max(10 * 1024 * 1024, M.PHOTO_TOO_BIG),
});

export const orderBodySchema = z.strictObject({
	spaceId,
	supplierId: idString,
	lines,
	note,
});
export const orderPatchSchema = orderBodySchema.partial();
export const emailBodySchema = z.strictObject({
	to: z.union([z.literal("supplier"), idString]),
});

export const listQuerySchema = z.object({
	spaceId,
	status: z.string().max(20).optional(),
	cursor: idString.optional(),
	limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const idParamSchema = z.object({ wsId: idString, id: idString });
export const photoParamSchema = z.object({
	wsId: idString,
	id: idString,
	n: z.coerce.number().int().min(0).max(4),
});
export type ListQuery = z.infer<typeof listQuerySchema>;
export type OrderBody = z.infer<typeof orderBodySchema>;
export type DeliveryBody = z.infer<typeof deliveryBodySchema>;
