import { Hono } from "hono";
import {
	requireCaller,
	requireMembership,
} from "@/middlewares/auth/workspace-guards";
import { wsIdParamSchema } from "@/modules/workspace/workspace.schema";
import { JwtService, ZodEngine } from "@/services";
import { stockController as h } from "./stock.controller";
import {
	adjustBodySchema,
	deliveryBodySchema,
	deliveryPatchSchema,
	emailBodySchema,
	idParamSchema,
	listQuerySchema,
	materialBodySchema,
	materialPatchSchema,
	orderBodySchema,
	orderPatchSchema,
	photoParamSchema,
	photoPresignSchema,
	reasonBodySchema,
	stockQuerySchema,
	supplierBodySchema,
	supplierPatchSchema,
	useBodySchema,
} from "./stock.schema";

const jwt = JwtService.getInstance();
const zod = ZodEngine.getInstance();
const q = { log: false } as const;

/* @info - Every route: jwt, caller, Zod, `requireMembership`, then the role and Space rule in the service.
 * A non-member gets 404 from the guard, a wrong role or Space gets 403 from the service. */
const ws = [
	jwt.validateToken,
	requireCaller,
	zod.validate.params(wsIdParamSchema),
	requireMembership,
] as const;
const byId = [
	jwt.validateToken,
	requireCaller,
	zod.validate.params(idParamSchema),
	requireMembership,
] as const;

/** @info - Mounted at /workspaces/:wsId. Specific paths come before `:id` paths. */
export const stockRouter = new Hono({ strict: true });

stockRouter.get("/materials", ...ws, h.materials);
stockRouter.post(
	"/materials",
	...ws,
	zod.validate.body(materialBodySchema, q),
	h.createMaterial,
);
stockRouter.patch(
	"/materials/:id",
	...byId,
	zod.validate.body(materialPatchSchema, q),
	h.updateMaterial,
);
stockRouter.post("/materials/:id/archive", ...byId, h.archiveMaterial);

stockRouter.get("/suppliers", ...ws, h.suppliers);
stockRouter.post(
	"/suppliers",
	...ws,
	zod.validate.body(supplierBodySchema, q),
	h.createSupplier,
);
stockRouter.patch(
	"/suppliers/:id",
	...byId,
	zod.validate.body(supplierPatchSchema, q),
	h.updateSupplier,
);

stockRouter.get("/stock", ...ws, zod.validate.query(stockQuerySchema), h.stock);
stockRouter.post(
	"/stock/use",
	...ws,
	zod.validate.body(useBodySchema, q),
	h.use,
);
stockRouter.post(
	"/stock/adjust",
	...ws,
	zod.validate.body(adjustBodySchema, q),
	h.adjust,
);

stockRouter.post(
	"/deliveries/photo/presign",
	...ws,
	zod.validate.body(photoPresignSchema, q),
	h.deliveryPresign,
);
stockRouter.get(
	"/deliveries",
	...ws,
	zod.validate.query(listQuerySchema),
	h.deliveries,
);
stockRouter.post(
	"/deliveries",
	...ws,
	zod.validate.body(deliveryBodySchema, q),
	h.createDelivery,
);
stockRouter.get("/deliveries/:id", ...byId, h.delivery);
stockRouter.patch(
	"/deliveries/:id",
	...byId,
	zod.validate.body(deliveryPatchSchema, q),
	h.updateDelivery,
);
stockRouter.post("/deliveries/:id/receive", ...byId, h.receive);
stockRouter.post(
	"/deliveries/:id/dispute",
	...byId,
	zod.validate.body(reasonBodySchema, q),
	h.dispute,
);
stockRouter.get(
	"/deliveries/:id/photos/:n",
	jwt.validateToken,
	requireCaller,
	zod.validate.params(photoParamSchema),
	requireMembership,
	h.deliveryPhoto,
);
stockRouter.post(
	"/deliveries/:id/email",
	...byId,
	zod.validate.body(emailBodySchema, q),
	h.emailDelivery,
);
stockRouter.get("/deliveries/:id/print", ...byId, h.delivery);

stockRouter.get(
	"/orders",
	...ws,
	zod.validate.query(listQuerySchema),
	h.orders,
);
stockRouter.post(
	"/orders",
	...ws,
	zod.validate.body(orderBodySchema, q),
	h.createOrder,
);
stockRouter.get("/orders/:id", ...byId, h.order);
stockRouter.patch(
	"/orders/:id",
	...byId,
	zod.validate.body(orderPatchSchema, q),
	h.updateOrder,
);
stockRouter.post("/orders/:id/submit", ...byId, h.submit);
stockRouter.post("/orders/:id/approve", ...byId, h.approve);
stockRouter.post(
	"/orders/:id/return",
	...byId,
	zod.validate.body(reasonBodySchema, q),
	h.returnOrder,
);
stockRouter.post("/orders/:id/send", ...byId, h.send);
stockRouter.post(
	"/orders/:id/cancel",
	...byId,
	zod.validate.body(reasonBodySchema, q),
	h.cancel,
);
stockRouter.post(
	"/orders/:id/email",
	...byId,
	zod.validate.body(emailBodySchema, q),
	h.emailOrder,
);
stockRouter.get("/orders/:id/print", ...byId, h.order);
