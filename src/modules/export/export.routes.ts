import { Hono } from "hono";
import { requireCaller } from "@/middlewares/auth/workspace-guards";
import { wsIdParamSchema } from "@/modules/workspace/workspace.schema";
import { JwtService, ZodEngine } from "@/services";
import { ExportController } from "./export.controller";
import { exportBodySchema, exportParamsSchema } from "./export.schema";

const controller = ExportController.getInstance();
const jwtService = JwtService.getInstance();
const zodEngine = ZodEngine.getInstance();
const auth = [jwtService.validateToken, requireCaller] as const;

/**
 * @info - Mounted at /workspaces/:wsId/exports. Guards: jwt, caller, Zod, then the Admin check,
 * the plan check (audit) and the Workspace lookup inside ExportService. A non-member gets 404.
 */
export const exportRouter = new Hono({ strict: true });
exportRouter.post(
	"/",
	...auth,
	zodEngine.validate.params(wsIdParamSchema),
	zodEngine.validate.body(exportBodySchema, { log: false }),
	controller.request,
);
exportRouter.get(
	"/:exportId",
	...auth,
	zodEngine.validate.params(exportParamsSchema),
	controller.status,
);
exportRouter.get(
	"/:exportId/download",
	...auth,
	zodEngine.validate.params(exportParamsSchema),
	controller.download,
);
