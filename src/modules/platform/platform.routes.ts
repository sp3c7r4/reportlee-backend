import { Hono } from "hono";
import { metadataGrabber } from "@/middlewares";
import { adminBlogRouter } from "@/modules/blog";
import { JwtService, ZodEngine } from "@/services";
import { PlatformController } from "./platform.controller";
import { requirePlatformAdmin } from "./platform.guard";
import {
	adminLoginSchema,
	adminVerifySchema,
	auditQuerySchema,
	grantSchema,
	operatorParamSchema,
	refreshSchema,
} from "./platform.schema";

/**
 * @info - Mounted at /admin. The four sign-in routes are public by design (the protection is the
 * second step, the throttle and the uniform answers). Everything registered after the `use` line is
 * behind `requirePlatformAdmin`, and a test lists every route to prove nothing escapes it.
 */
export const platformRouter = new Hono({ strict: true });
const controller = PlatformController.getInstance();
const jwt = JwtService.getInstance();
const zod = ZodEngine.getInstance();
const quiet = { log: false } as const;

/* @info - Every answer under /admin, public or not, stays out of search engines and caches. */
/* @info - Without this the audit log has no address or browser for any operator action. */
platformRouter.use("*", metadataGrabber);

platformRouter.use("*", async (c, next) => {
	c.header("X-Robots-Tag", "noindex, nofollow");
	c.header("Cache-Control", "no-store");
	await next();
});

platformRouter.post(
	"/auth/login",
	zod.validate.body(adminLoginSchema, quiet),
	controller.login,
);
platformRouter.post(
	"/auth/verify",
	zod.validate.body(adminVerifySchema, quiet),
	controller.verify,
);
platformRouter.post(
	"/auth/refresh",
	zod.validate.body(refreshSchema, quiet),
	controller.refresh,
);
platformRouter.post(
	"/auth/logout",
	zod.validate.body(refreshSchema, quiet),
	controller.logout,
);

platformRouter.use("*", jwt.validateToken, requirePlatformAdmin);

platformRouter.route("/blog", adminBlogRouter);
platformRouter.get("/me", controller.me);
platformRouter.get("/operators", controller.listOperators);
platformRouter.post(
	"/operators",
	zod.validate.body(grantSchema, quiet),
	controller.grant,
);
platformRouter.delete(
	"/operators/:userId",
	zod.validate.params(operatorParamSchema),
	controller.revoke,
);
platformRouter.get(
	"/audit",
	zod.validate.query(auditQuerySchema),
	controller.audit,
);
