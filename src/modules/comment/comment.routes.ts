import { Hono } from "hono";
import { requireCaller } from "@/middlewares/auth/workspace-guards";
import { JwtService, ZodEngine } from "@/services";
import { CommentController } from "./comment.controller";
import { commentBodySchema, commentParamsSchema } from "./comment.schema";

const controller = CommentController.getInstance();
const jwtService = JwtService.getInstance();
const zodEngine = ZodEngine.getInstance();

/**
 * @info - Mounted at /reports/:id/comments. Guards in order: jwt, caller, Zod params, then
 * ReportAccess inside the service (404 for a stranger, 403 for a reader who may not write).
 */
export const commentRouter = new Hono({ strict: true });
const byReport = [
	jwtService.validateToken,
	requireCaller,
	zodEngine.validate.params(commentParamsSchema),
] as const;
commentRouter.get("/", ...byReport, controller.list);
commentRouter.post(
	"/",
	...byReport,
	zodEngine.validate.body(commentBodySchema, { log: false }),
	controller.post,
);
