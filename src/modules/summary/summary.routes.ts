import { Hono } from "hono";
import {
	requireCaller,
	requireMembership,
} from "@/middlewares/auth/workspace-guards";
import { wsIdParamSchema } from "@/modules/workspace/workspace.schema";
import { JwtService, ZodEngine } from "@/services";
import { SummaryController } from "./summary.controller";
import { summaryListQuerySchema, summaryParamSchema } from "./summary.schema";

const controller = SummaryController.getInstance();
const jwtService = JwtService.getInstance();
const zodEngine = ZodEngine.getInstance();
const auth = [
	jwtService.validateToken,
	requireCaller,
	zodEngine.validate.params(wsIdParamSchema),
	requireMembership,
] as const;
const byId = [
	jwtService.validateToken,
	requireCaller,
	zodEngine.validate.params(summaryParamSchema),
	requireMembership,
] as const;

/**
 * @info - Mounted at /workspaces/:wsId/summaries. Guards: jwt, caller, Zod, `requireMembership`, then the
 * role and Space scope in SummaryService. A non-member gets 404, Staff get 403.
 */
export const summaryRouter = new Hono({ strict: true });
summaryRouter.get(
	"/",
	...auth,
	zodEngine.validate.query(summaryListQuerySchema),
	controller.list,
);
summaryRouter.get("/:id", ...byId, controller.read);
summaryRouter.post("/:id/regenerate", ...byId, controller.regenerate);
