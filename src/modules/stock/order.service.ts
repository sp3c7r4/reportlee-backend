import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { getDb, getReader, type Tx } from "@/db/postgres.db";
import { CodedConflictError, CodedForbiddenError, FieldError } from "@/errors";
import { throwNotFoundError } from "@/helpers/errors";
import { AuditLogService } from "@/modules/audit/audit-log.service";
import { memberships } from "@/modules/membership/membership.model";
import type { Caller } from "@/modules/membership/membership.service";
import { spaces } from "@/modules/space/space.model";
import { users } from "@/modules/user/user.model";
import { sendRecordEmail } from "./share.service";
import {
	assertManager,
	assertSpaceAccess,
	assertWritable,
	checkSupplierAndMaterials,
	isManager,
	listSpace,
	poNumber,
	spaceFor,
} from "./stock.common";
import { STOCK_MESSAGES as M } from "./stock.message";
import {
	materials,
	type OrderStatus,
	orderCounters,
	purchaseOrderLines,
	purchaseOrders,
	suppliers,
} from "./stock.model";
import type { ListQuery, OrderBody } from "./stock.schema";

const audit = AuditLogService.getInstance();

export type OrderDto = Awaited<ReturnType<OrderService["one"]>>;

/**
 * @info - Purchase orders: quantities only, never a price (AC7). The state moves one way, and every move is a
 * conditional UPDATE on the expected state, so two people acting at once cannot both win.
 */
export class OrderService {
	private static instance: OrderService;
	static getInstance() {
		if (!OrderService.instance) OrderService.instance = new OrderService();
		return OrderService.instance;
	}
	private constructor() {}

	private names = async (ids: (number | null)[]) => {
		const wanted = ids.filter((i): i is number => i !== null);
		if (wanted.length === 0) return new Map<number, string>();
		const rows = await getReader()
			.select({
				id: memberships.id,
				name: sql<string>`${users.firstName} || ' ' || ${users.lastName}`,
			})
			.from(memberships)
			.innerJoin(users, eq(users.id, memberships.userId))
			.where(inArray(memberships.id, wanted));
		return new Map(rows.map((r) => [r.id, r.name]));
	};

	/** @info - What this viewer may do next, so the screen never shows a button the server would refuse. */
	private actions = (caller: Caller, o: typeof purchaseOrders.$inferSelect) => {
		const mine = o.requestedBy === caller.membershipId;
		const manager = isManager(caller);
		const out: string[] = [];
		if (o.status === "draft" && (mine || manager)) out.push("edit", "submit");
		if (o.status === "submitted" && manager) {
			if (!mine) out.push("approve");
			out.push("return");
		}
		if (o.status === "approved" && manager) out.push("send");
		if (
			["draft", "submitted", "approved"].includes(o.status) &&
			(mine || manager)
		)
			out.push("cancel");
		if (o.status !== "draft" && o.status !== "cancelled") out.push("email");
		return out;
	};

	one = async (caller: Caller, id: number) => {
		const [r] = await getReader()
			.select({
				o: purchaseOrders,
				spaceName: spaces.name,
				supplierName: suppliers.name,
			})
			.from(purchaseOrders)
			.innerJoin(spaces, eq(spaces.id, purchaseOrders.spaceId))
			.innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
			.where(
				and(
					eq(purchaseOrders.id, id),
					eq(purchaseOrders.workspaceId, caller.workspaceId),
				),
			);
		if (!r) return throwNotFoundError(M.NOT_FOUND);
		assertSpaceAccess(caller, r.o.spaceId);
		const lines = await getReader()
			.select({
				materialId: purchaseOrderLines.materialId,
				name: materials.name,
				unit: materials.unit,
				quantity: purchaseOrderLines.quantity,
				received: purchaseOrderLines.received,
			})
			.from(purchaseOrderLines)
			.innerJoin(materials, eq(materials.id, purchaseOrderLines.materialId))
			.where(eq(purchaseOrderLines.orderId, id))
			.orderBy(purchaseOrderLines.id);
		const who = await this.names([r.o.requestedBy, r.o.approvedBy, r.o.sentBy]);
		return {
			id: String(r.o.id),
			number: poNumber(r.o.number),
			spaceId: String(r.o.spaceId),
			spaceName: r.spaceName,
			supplierId: String(r.o.supplierId),
			supplierName: r.supplierName,
			status: r.o.status,
			note: r.o.note,
			reason: r.o.reason,
			requestedBy: who.get(r.o.requestedBy) ?? "",
			approvedBy:
				r.o.approvedBy === null ? null : (who.get(r.o.approvedBy) ?? null),
			approvedAt: r.o.approvedAt?.toISOString() ?? null,
			sentBy: r.o.sentBy === null ? null : (who.get(r.o.sentBy) ?? null),
			sentAt: r.o.sentAt?.toISOString() ?? null,
			createdAt: r.o.createdAt.toISOString(),
			lines: lines.map((l) => ({ ...l, materialId: String(l.materialId) })),
			actions: this.actions(caller, r.o),
		};
	};

	list = async (caller: Caller, q: ListQuery) => {
		const space = listSpace(caller, q.spaceId);
		const rows = await getReader()
			.select({ id: purchaseOrders.id })
			.from(purchaseOrders)
			.where(
				and(
					eq(purchaseOrders.workspaceId, caller.workspaceId),
					space === null ? undefined : eq(purchaseOrders.spaceId, space),
					q.status
						? eq(purchaseOrders.status, q.status as OrderStatus)
						: undefined,
					q.cursor ? lt(purchaseOrders.id, Number(q.cursor)) : undefined,
				),
			)
			.orderBy(desc(purchaseOrders.id))
			.limit(q.limit + 1);
		const page = rows.slice(0, q.limit);
		return {
			items: await Promise.all(page.map((r) => this.one(caller, r.id))),
			nextCursor: rows.length > q.limit ? String(page.at(-1)?.id) : null,
		};
	};

	/** @info - D4. The counter row is updated and read in one statement, inside the same transaction as the order. */
	private nextNumber = async (tx: Tx, workspaceId: number) => {
		const [row] = await tx
			.insert(orderCounters)
			.values({ workspaceId, lastNumber: 1 })
			.onConflictDoUpdate({
				target: orderCounters.workspaceId,
				set: { lastNumber: sql`${orderCounters.lastNumber} + 1` },
			})
			.returning({ n: orderCounters.lastNumber });
		if (!row) throw new Error("order counter failed");
		return row.n;
	};

	create = async (caller: Caller, body: OrderBody) => {
		await assertWritable(caller.workspaceId);
		const spaceId = await spaceFor(caller, body.spaceId);
		await checkSupplierAndMaterials(caller, body);
		const id = await getDb().transaction(async (tx) => {
			const number = await this.nextNumber(tx, caller.workspaceId);
			const [o] = await tx
				.insert(purchaseOrders)
				.values({
					workspaceId: caller.workspaceId,
					spaceId,
					supplierId: Number(body.supplierId),
					number,
					note: body.note ?? null,
					requestedBy: caller.membershipId,
				})
				.returning({ id: purchaseOrders.id });
			if (!o) throw new Error("order insert failed");
			await tx.insert(purchaseOrderLines).values(
				body.lines.map((l) => ({
					orderId: o.id,
					materialId: Number(l.materialId),
					quantity: l.quantity,
				})),
			);
			await audit.record(tx, {
				workspaceId: caller.workspaceId,
				actorMembershipId: caller.membershipId,
				action: "order.created",
				target: `order:${o.id}`,
				summary: `Order ${poNumber(number)} created`,
			});
			return o.id;
		});
		return this.one(caller, id);
	};

	update = async (caller: Caller, id: number, body: Partial<OrderBody>) => {
		await assertWritable(caller.workspaceId);
		const current = await this.one(caller, id);
		if (!current.actions.includes("edit"))
			throw new CodedConflictError(M.NOT_DRAFT, "NOT_DRAFT");
		await checkSupplierAndMaterials(caller, body);
		await getDb().transaction(async (tx) => {
			const values = {
				...(body.supplierId && { supplierId: Number(body.supplierId) }),
				...(body.note !== undefined && { note: body.note }),
			};
			/* @info - A lines-only edit has nothing to set on the order itself; drizzle refuses an empty SET. */
			const set = await tx
				.update(purchaseOrders)
				.set(
					Object.keys(values).length > 0
						? values
						: { workspaceId: caller.workspaceId },
				)
				.where(
					and(eq(purchaseOrders.id, id), eq(purchaseOrders.status, "draft")),
				)
				.returning({ id: purchaseOrders.id });
			if (set.length === 0)
				throw new CodedConflictError(M.NOT_DRAFT, "NOT_DRAFT");
			if (body.lines) {
				await tx
					.delete(purchaseOrderLines)
					.where(eq(purchaseOrderLines.orderId, id));
				await tx.insert(purchaseOrderLines).values(
					body.lines.map((l) => ({
						orderId: id,
						materialId: Number(l.materialId),
						quantity: l.quantity,
					})),
				);
			}
		});
		return this.one(caller, id);
	};

	/** @info - One conditional move. Zero rows back means the state was not what the caller thought: 409 (AC8). */
	private transition = async (
		caller: Caller,
		id: number,
		from: OrderStatus[],
		to: OrderStatus,
		action:
			| "order.submitted"
			| "order.approved"
			| "order.returned"
			| "order.sent"
			| "order.cancelled",
		extra: Partial<typeof purchaseOrders.$inferInsert> = {},
	) => {
		await assertWritable(caller.workspaceId);
		const [o] = await getDb()
			.select()
			.from(purchaseOrders)
			.where(
				and(
					eq(purchaseOrders.id, id),
					eq(purchaseOrders.workspaceId, caller.workspaceId),
				),
			);
		if (!o) return throwNotFoundError(M.NOT_FOUND);
		assertSpaceAccess(caller, o.spaceId);
		await getDb().transaction(async (tx) => {
			const moved = await tx
				.update(purchaseOrders)
				.set({ status: to, ...extra })
				.where(
					and(eq(purchaseOrders.id, id), inArray(purchaseOrders.status, from)),
				)
				.returning({ id: purchaseOrders.id });
			if (moved.length === 0)
				throw new CodedConflictError(M.WRONG_STATE, "WRONG_STATE");
			await audit.record(tx, {
				workspaceId: caller.workspaceId,
				actorMembershipId: caller.membershipId,
				action,
				target: `order:${id}`,
				summary: `Order ${poNumber(o.number)} ${to}`,
			});
		});
		return o;
	};

	private requesterOrManager = async (caller: Caller, id: number) => {
		const [o] = await getReader()
			.select({
				by: purchaseOrders.requestedBy,
				ws: purchaseOrders.workspaceId,
			})
			.from(purchaseOrders)
			.where(eq(purchaseOrders.id, id));
		if (!o || o.ws !== caller.workspaceId)
			return throwNotFoundError(M.NOT_FOUND);
		if (o.by !== caller.membershipId && !isManager(caller))
			throw new CodedForbiddenError(M.NOT_MANAGER, "NOT_MANAGER");
		return o;
	};

	submit = async (caller: Caller, id: number) => {
		await this.requesterOrManager(caller, id);
		await this.transition(
			caller,
			id,
			["draft"],
			"submitted",
			"order.submitted",
		);
		return this.one(caller, id);
	};

	/** @info - D5. Nobody approves their own order, whatever their role. */
	approve = async (caller: Caller, id: number) => {
		assertManager(caller);
		const o = await this.requesterOrManager(caller, id);
		if (o.by === caller.membershipId)
			throw new CodedForbiddenError(M.SELF_APPROVE, "SELF_APPROVE");
		await this.transition(
			caller,
			id,
			["submitted"],
			"approved",
			"order.approved",
			{
				approvedBy: caller.membershipId,
				approvedAt: new Date(),
			},
		);
		return this.one(caller, id);
	};

	return = async (caller: Caller, id: number, reason: string) => {
		assertManager(caller);
		await this.transition(
			caller,
			id,
			["submitted"],
			"draft",
			"order.returned",
			{ reason },
		);
		return this.one(caller, id);
	};

	cancel = async (caller: Caller, id: number, reason: string) => {
		await this.requesterOrManager(caller, id);
		await this.transition(
			caller,
			id,
			["draft", "submitted", "approved"],
			"cancelled",
			"order.cancelled",
			{
				reason,
			},
		);
		return this.one(caller, id);
	};

	/** @info - Sending needs `approved` and a supplier address. The email is queued after commit, never inline (AC10). */
	send = async (caller: Caller, id: number) => {
		assertManager(caller);
		const [o] = await getReader()
			.select({ o: purchaseOrders, email: suppliers.email })
			.from(purchaseOrders)
			.innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
			.where(
				and(
					eq(purchaseOrders.id, id),
					eq(purchaseOrders.workspaceId, caller.workspaceId),
				),
			);
		if (!o) return throwNotFoundError(M.NOT_FOUND);
		assertSpaceAccess(caller, o.o.spaceId);
		if (o.o.status !== "approved")
			throw new CodedConflictError(M.WRONG_STATE, "WRONG_STATE");
		if (!o.email) throw new FieldError({ supplierId: M.SUPPLIER_NO_EMAIL });
		await this.transition(caller, id, ["approved"], "sent", "order.sent", {
			sentBy: caller.membershipId,
			sentAt: new Date(),
		});
		const dto = await this.one(caller, id);
		/* @info - The order is already sent. If the daily cap or the queue refuses the email, say so, never pretend. */
		const emailQueued = await sendRecordEmail(caller, "order", dto, o.email)
			.then(() => true)
			.catch(() => false);
		return { ...dto, emailQueued };
	};
}
