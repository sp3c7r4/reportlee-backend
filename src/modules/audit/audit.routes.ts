import { Hono } from "hono";
import {
	requireCaller,
	requireMembership,
	requireWorkspaceRole,
} from "@/middlewares/auth/workspace-guards";
import { wsIdParamSchema } from "@/modules/workspace/workspace.schema";
import { JwtService, ZodEngine } from "@/services";
import { listAudit } from "./audit.controller";
import { auditQuerySchema } from "./audit.schema";

const jwtService = JwtService.getInstance();
const zodEngine = ZodEngine.getInstance();

/** @info - Mounted at /workspaces/:wsId/audit in src/routes/router.ts. Admin only: the trail names who did what. */
export const auditRouter = new Hono({ strict: true });
auditRouter.get(
	"/",
	jwtService.validateToken,
	requireCaller,
	zodEngine.validate.params(wsIdParamSchema),
	requireMembership,
	requireWorkspaceRole("admin"),
	zodEngine.validate.query(auditQuerySchema),
	listAudit,
);
