import type { Context } from "hono";
import { StatusCodes } from "http-status-codes";
import { CodedConflictError } from "@/errors";
import { sendSuccessResponse } from "@/helpers/response";
import type { Caller } from "@/modules/membership/membership.service";
import { CatalogService } from "./catalog.service";
import { DeliveryService } from "./delivery.service";
import { OrderService } from "./order.service";
import { emailRecord } from "./share.service";
import { STOCK_MESSAGES as M } from "./stock.message";
import type { DeliveryBody, ListQuery, OrderBody } from "./stock.schema";

const quiet = { log: false } as const;
const caller = (c: Context) => c.get("caller") as Caller;
const valid = <T>(c: Context, target: "query" | "param" | "json"): T =>
	(c.req as unknown as { valid: (t: string) => T }).valid(target);
const idOf = (c: Context) => Number(valid<{ id: string }>(c, "param").id);
const body = <T>(c: Context) => valid<T>(c, "json");
const ok = (
	c: Context,
	data: unknown,
	status: 200 | 201 | 202 = StatusCodes.OK,
) => sendSuccessResponse(c, data, status, quiet);

const catalog = CatalogService.getInstance();
const deliveries = DeliveryService.getInstance();
const orders = OrderService.getInstance();

/** @info - Thin: validated input goes to the service, which owns every role and Space rule. */
export const stockController = {
	materials: async (c: Context) =>
		ok(c, await catalog.listMaterials(caller(c))),
	createMaterial: async (c: Context) =>
		ok(
			c,
			await catalog.createMaterial(caller(c), body(c)),
			StatusCodes.CREATED,
		),
	updateMaterial: async (c: Context) =>
		ok(c, await catalog.updateMaterial(caller(c), idOf(c), body(c))),
	archiveMaterial: async (c: Context) =>
		ok(c, await catalog.archiveMaterial(caller(c), idOf(c))),
	suppliers: async (c: Context) =>
		ok(c, await catalog.listSuppliers(caller(c))),
	createSupplier: async (c: Context) =>
		ok(
			c,
			await catalog.createSupplier(caller(c), body(c)),
			StatusCodes.CREATED,
		),
	updateSupplier: async (c: Context) =>
		ok(c, await catalog.updateSupplier(caller(c), idOf(c), body(c))),
	stock: async (c: Context) =>
		ok(
			c,
			await catalog.stock(
				caller(c),
				valid<{ spaceId?: string }>(c, "query").spaceId,
			),
		),
	use: async (c: Context) =>
		ok(c, await catalog.use(caller(c), body(c)), StatusCodes.CREATED),
	adjust: async (c: Context) =>
		ok(c, await catalog.adjust(caller(c), body(c)), StatusCodes.CREATED),

	deliveryPresign: async (c: Context) =>
		ok(
			c,
			await deliveries.presignPhoto(caller(c), body(c)),
			StatusCodes.CREATED,
		),
	deliveries: async (c: Context) =>
		ok(c, await deliveries.list(caller(c), valid<ListQuery>(c, "query"))),
	createDelivery: async (c: Context) =>
		ok(
			c,
			await deliveries.create(caller(c), body<DeliveryBody>(c)),
			StatusCodes.CREATED,
		),
	delivery: async (c: Context) =>
		ok(c, await deliveries.get(caller(c), idOf(c))),
	updateDelivery: async (c: Context) =>
		ok(c, await deliveries.update(caller(c), idOf(c), body(c))),
	receive: async (c: Context) =>
		ok(c, await deliveries.receive(caller(c), idOf(c))),
	dispute: async (c: Context) =>
		ok(
			c,
			await deliveries.dispute(
				caller(c),
				idOf(c),
				body<{ reason: string }>(c).reason,
			),
		),
	deliveryPhoto: async (c: Context) =>
		ok(
			c,
			await deliveries.photoLink(
				caller(c),
				idOf(c),
				valid<{ n: number }>(c, "param").n,
			),
		),
	emailDelivery: async (c: Context) =>
		ok(
			c,
			await emailRecord(
				caller(c),
				"delivery",
				{
					...(await deliveries.get(caller(c), idOf(c))),
					number: undefined,
				},
				body<{ to: string }>(c).to,
			),
			StatusCodes.ACCEPTED,
		),

	orders: async (c: Context) =>
		ok(c, await orders.list(caller(c), valid<ListQuery>(c, "query"))),
	createOrder: async (c: Context) =>
		ok(
			c,
			await orders.create(caller(c), body<OrderBody>(c)),
			StatusCodes.CREATED,
		),
	order: async (c: Context) => ok(c, await orders.one(caller(c), idOf(c))),
	updateOrder: async (c: Context) =>
		ok(c, await orders.update(caller(c), idOf(c), body(c))),
	submit: async (c: Context) => ok(c, await orders.submit(caller(c), idOf(c))),
	approve: async (c: Context) =>
		ok(c, await orders.approve(caller(c), idOf(c))),
	returnOrder: async (c: Context) =>
		ok(
			c,
			await orders.return(
				caller(c),
				idOf(c),
				body<{ reason: string }>(c).reason,
			),
		),
	send: async (c: Context) => ok(c, await orders.send(caller(c), idOf(c))),
	cancel: async (c: Context) =>
		ok(
			c,
			await orders.cancel(
				caller(c),
				idOf(c),
				body<{ reason: string }>(c).reason,
			),
		),
	emailOrder: async (c: Context) => {
		const order = await orders.one(caller(c), idOf(c));
		/* @info - The screen hides Email for a draft or cancelled order; the server enforces it too. */
		if (!order.actions.includes("email"))
			throw new CodedConflictError(M.EMAIL_STATE, "EMAIL_STATE");
		return ok(
			c,
			await emailRecord(caller(c), "order", order, body<{ to: string }>(c).to),
			StatusCodes.ACCEPTED,
		);
	},
};
