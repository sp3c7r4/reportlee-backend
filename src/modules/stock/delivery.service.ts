import { and, desc, eq, lt, sql } from "drizzle-orm";
import { getDb, getReader, type Tx } from "@/db/postgres.db";
import { CodedConflictError, CodedForbiddenError, FieldError } from "@/errors";
import { throwNotFoundError } from "@/helpers/errors";
import { generateMediaKey } from "@/helpers/id-generators";
import { AuditLogService } from "@/modules/audit/audit-log.service";
import type { Caller } from "@/modules/membership/membership.service";
import { spaces } from "@/modules/space/space.model";
import { StorageService } from "@/services/storage.service";
import {
	assertSpaceAccess,
	assertWritable,
	checkSupplierAndMaterials,
	isManager,
	listSpace,
	spaceFor,
} from "./stock.common";
import { STOCK_MESSAGES as M } from "./stock.message";
import {
	deliveryNoteLines,
	deliveryNotes,
	materialMovements,
	materials,
	purchaseOrderLines,
	purchaseOrders,
	suppliers,
} from "./stock.model";
import type { DeliveryBody, ListQuery } from "./stock.schema";

const audit = AuditLogService.getInstance();
const EXT = {
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
} as const;
const prefix = (c: Caller) =>
	`reportlee/delivery-notes/${c.workspaceId}/${c.membershipId}/`;

/** @info - A key from the caller's own presign in this Workspace, so nobody attaches another's file (D9). */
const ownedKeys = (caller: Caller, keys: string[]) => {
	for (const k of keys)
		if (
			!k.startsWith(prefix(caller)) ||
			k.includes("..") ||
			!/\.(jpg|png|webp)$/.test(k)
		)
			throw new FieldError({ photoKeys: M.PHOTO_INVALID });
	return keys;
};

export type DeliveryDto = Awaited<ReturnType<DeliveryService["one"]>>;

/** @info - Delivery notes: a draft, then received (stock moves once) or disputed (stock never moves). */
export class DeliveryService {
	private static instance: DeliveryService;
	static getInstance() {
		if (!DeliveryService.instance)
			DeliveryService.instance = new DeliveryService();
		return DeliveryService.instance;
	}
	private constructor() {}

	presignPhoto = async (
		caller: Caller,
		body: { contentType: string; size: number },
	) => {
		/* @info - Any member may take a photo; the Space is checked when the note is saved. */
		await assertWritable(caller.workspaceId);
		const key = generateMediaKey(
			"delivery-notes",
			EXT[body.contentType as keyof typeof EXT],
			`${caller.workspaceId}/${caller.membershipId}`,
		);
		const signed =
			await StorageService.getInstance().generatePresignedUploadUrl({
				key,
				contentType: body.contentType,
				contentLength: body.size,
				expiresIn: 300,
			});
		return { uploadUrl: signed.url, key: signed.key };
	};

	private db = (tx?: Tx) => tx ?? getReader();

	one = async (caller: Caller, id: number, tx?: Tx) => {
		const [n] = await this.db(tx)
			.select({
				n: deliveryNotes,
				spaceName: spaces.name,
				supplierName: suppliers.name,
				orderNumber: purchaseOrders.number,
			})
			.from(deliveryNotes)
			.innerJoin(spaces, eq(spaces.id, deliveryNotes.spaceId))
			.innerJoin(suppliers, eq(suppliers.id, deliveryNotes.supplierId))
			.leftJoin(purchaseOrders, eq(purchaseOrders.id, deliveryNotes.orderId))
			.where(
				and(
					eq(deliveryNotes.id, id),
					eq(deliveryNotes.workspaceId, caller.workspaceId),
				),
			);
		if (!n) return throwNotFoundError(M.NOT_FOUND);
		assertSpaceAccess(caller, n.n.spaceId);
		const lines = await this.db(tx)
			.select({
				materialId: deliveryNoteLines.materialId,
				name: materials.name,
				unit: materials.unit,
				quantity: deliveryNoteLines.quantity,
			})
			.from(deliveryNoteLines)
			.innerJoin(materials, eq(materials.id, deliveryNoteLines.materialId))
			.where(eq(deliveryNoteLines.deliveryNoteId, id))
			.orderBy(deliveryNoteLines.id);
		return {
			id: String(n.n.id),
			spaceId: String(n.n.spaceId),
			spaceName: n.spaceName,
			supplierId: String(n.n.supplierId),
			supplierName: n.supplierName,
			orderId: n.n.orderId === null ? null : String(n.n.orderId),
			orderNumber: n.orderNumber,
			ref: n.n.ref,
			status: n.n.status,
			lines: lines.map((l) => ({ ...l, materialId: String(l.materialId) })),
			photoCount: n.n.photoKeys.length,
			note: n.n.note,
			disputeReason: n.n.disputeReason,
			receivedAt: n.n.receivedAt?.toISOString() ?? null,
			createdAt: n.n.createdAt.toISOString(),
		};
	};

	get = (caller: Caller, id: number) => this.one(caller, id);

	list = async (caller: Caller, q: ListQuery) => {
		const space = listSpace(caller, q.spaceId);
		const rows = await getReader()
			.select({ id: deliveryNotes.id })
			.from(deliveryNotes)
			.where(
				and(
					eq(deliveryNotes.workspaceId, caller.workspaceId),
					space === null ? undefined : eq(deliveryNotes.spaceId, space),
					q.status ? eq(deliveryNotes.status, q.status as never) : undefined,
					q.cursor ? lt(deliveryNotes.id, Number(q.cursor)) : undefined,
				),
			)
			.orderBy(desc(deliveryNotes.id))
			.limit(q.limit + 1);
		const page = rows.slice(0, q.limit);
		return {
			items: await Promise.all(page.map((r) => this.one(caller, r.id))),
			nextCursor: rows.length > q.limit ? String(page.at(-1)?.id) : null,
		};
	};

	/** @info - Every id the body names must belong to this Workspace, or the answer is a field error, never someone else's data. */
	private checkBody = async (
		caller: Caller,
		spaceId: number,
		body: {
			supplierId?: string;
			orderId?: string;
			lines?: { materialId: string }[];
		},
	) => {
		await checkSupplierAndMaterials(caller, body);
		if (body.orderId) {
			const [o] = await getReader()
				.select()
				.from(purchaseOrders)
				.where(
					and(
						eq(purchaseOrders.id, Number(body.orderId)),
						eq(purchaseOrders.workspaceId, caller.workspaceId),
						eq(purchaseOrders.spaceId, spaceId),
						eq(purchaseOrders.status, "sent"),
					),
				);
			if (!o || (body.supplierId && o.supplierId !== Number(body.supplierId)))
				throw new FieldError({ orderId: M.ORDER_INVALID });
		}
	};

	create = async (caller: Caller, body: DeliveryBody) => {
		await assertWritable(caller.workspaceId);
		const spaceId = await spaceFor(caller, body.spaceId);
		await this.checkBody(caller, spaceId, body);
		const keys = ownedKeys(caller, body.photoKeys);
		const id = await getDb().transaction(async (tx) => {
			const [n] = await tx
				.insert(deliveryNotes)
				.values({
					workspaceId: caller.workspaceId,
					spaceId,
					supplierId: Number(body.supplierId),
					orderId: body.orderId ? Number(body.orderId) : null,
					ref: body.ref ?? null,
					photoKeys: keys,
					note: body.note ?? null,
					createdBy: caller.membershipId,
				})
				.returning({ id: deliveryNotes.id });
			if (!n) throw new Error("delivery insert failed");
			await tx.insert(deliveryNoteLines).values(
				body.lines.map((l) => ({
					deliveryNoteId: n.id,
					materialId: Number(l.materialId),
					quantity: l.quantity,
				})),
			);
			await audit.record(tx, {
				workspaceId: caller.workspaceId,
				actorMembershipId: caller.membershipId,
				action: "delivery.created",
				target: `delivery:${n.id}`,
				summary: `Delivery note ${n.id} created`,
			});
			return n.id;
		});
		return this.one(caller, id);
	};

	/** @info - Only a draft changes, and only by who wrote it or a Head or Admin. */
	update = async (caller: Caller, id: number, body: Partial<DeliveryBody>) => {
		await assertWritable(caller.workspaceId);
		const current = await this.one(caller, id);
		const [raw] = await getDb()
			.select()
			.from(deliveryNotes)
			.where(eq(deliveryNotes.id, id));
		if (!raw) return throwNotFoundError(M.NOT_FOUND);
		if (raw.createdBy !== caller.membershipId && !isManager(caller))
			throw new CodedForbiddenError(M.NOT_MANAGER, "NOT_MANAGER");
		if (current.status !== "draft")
			throw new CodedConflictError(M.NOT_DRAFT, "NOT_DRAFT");
		await this.checkBody(caller, raw.spaceId, body);
		await getDb().transaction(async (tx) => {
			const set = await tx
				.update(deliveryNotes)
				.set({
					...(body.supplierId && { supplierId: Number(body.supplierId) }),
					...(body.orderId && { orderId: Number(body.orderId) }),
					...(body.ref !== undefined && { ref: body.ref }),
					...(body.note !== undefined && { note: body.note }),
					...(body.photoKeys && {
						photoKeys: ownedKeys(caller, body.photoKeys),
					}),
				})
				.where(and(eq(deliveryNotes.id, id), eq(deliveryNotes.status, "draft")))
				.returning({ id: deliveryNotes.id });
			if (set.length === 0)
				throw new CodedConflictError(M.NOT_DRAFT, "NOT_DRAFT");
			if (body.lines) {
				await tx
					.delete(deliveryNoteLines)
					.where(eq(deliveryNoteLines.deliveryNoteId, id));
				await tx.insert(deliveryNoteLines).values(
					body.lines.map((l) => ({
						deliveryNoteId: id,
						materialId: Number(l.materialId),
						quantity: l.quantity,
					})),
				);
			}
		});
		return this.one(caller, id);
	};

	/**
	 * @info - D3. The status flip is the lock: `WHERE status = 'draft'` returns one row for the first receive and
	 * none for a parallel one, which is a 409. Movements and order progress are written in the same transaction.
	 */
	receive = async (caller: Caller, id: number) => {
		await assertWritable(caller.workspaceId);
		await this.one(caller, id);
		await getDb().transaction(async (tx) => {
			const [n] = await tx
				.update(deliveryNotes)
				.set({
					status: "received",
					receivedBy: caller.membershipId,
					receivedAt: new Date(),
				})
				.where(
					and(
						eq(deliveryNotes.id, id),
						eq(deliveryNotes.workspaceId, caller.workspaceId),
						eq(deliveryNotes.status, "draft"),
					),
				)
				.returning();
			if (!n) throw new CodedConflictError(M.NOT_DRAFT, "NOT_DRAFT");
			const lines = await tx
				.select()
				.from(deliveryNoteLines)
				.where(eq(deliveryNoteLines.deliveryNoteId, id));
			await tx.insert(materialMovements).values(
				lines.map((l) => ({
					workspaceId: n.workspaceId,
					spaceId: n.spaceId,
					materialId: l.materialId,
					kind: "received" as const,
					quantity: l.quantity,
					deliveryNoteId: id,
					createdBy: caller.membershipId,
				})),
			);
			if (n.orderId) {
				for (const l of lines)
					await tx
						.update(purchaseOrderLines)
						.set({
							received: sql`${purchaseOrderLines.received} + ${l.quantity}`,
						})
						.where(
							and(
								eq(purchaseOrderLines.orderId, n.orderId),
								eq(purchaseOrderLines.materialId, l.materialId),
							),
						);
				/* @info - AC6: the order stays `sent` until every line is complete. */
				await tx.execute(sql`
					UPDATE purchase_orders SET status = 'received'
					WHERE id = ${n.orderId} AND status = 'sent'
					AND NOT EXISTS (SELECT 1 FROM purchase_order_lines l WHERE l.order_id = ${n.orderId} AND l.received < l.quantity)`);
			}
			await audit.record(tx, {
				workspaceId: caller.workspaceId,
				actorMembershipId: caller.membershipId,
				action: "delivery.received",
				target: `delivery:${id}`,
				summary: `Delivery note ${id} received, ${lines.length} lines`,
			});
		});
		return this.one(caller, id);
	};

	/** @info - AC5: a dispute changes no stock. */
	dispute = async (caller: Caller, id: number, reason: string) => {
		await assertWritable(caller.workspaceId);
		await this.one(caller, id);
		await getDb().transaction(async (tx) => {
			const [n] = await tx
				.update(deliveryNotes)
				.set({ status: "disputed", disputeReason: reason })
				.where(
					and(
						eq(deliveryNotes.id, id),
						eq(deliveryNotes.workspaceId, caller.workspaceId),
						eq(deliveryNotes.status, "draft"),
					),
				)
				.returning({ id: deliveryNotes.id });
			if (!n) throw new CodedConflictError(M.NOT_DRAFT, "NOT_DRAFT");
			await audit.record(tx, {
				workspaceId: caller.workspaceId,
				actorMembershipId: caller.membershipId,
				action: "delivery.disputed",
				target: `delivery:${id}`,
				summary: `Delivery note ${id} disputed`,
			});
		});
		return this.one(caller, id);
	};

	photoLink = async (caller: Caller, id: number, n: number) => {
		await this.one(caller, id);
		const [row] = await getReader()
			.select({ keys: deliveryNotes.photoKeys })
			.from(deliveryNotes)
			.where(eq(deliveryNotes.id, id));
		const key = row?.keys[n];
		if (!key) return throwNotFoundError(M.NOT_FOUND);
		const url = await StorageService.getInstance().generatePresignedDownloadUrl(
			{
				key,
				expiresIn: 300,
			},
		);
		return { url, expiresInSeconds: 300 };
	};
}
