import { Hono } from "hono";
import {
	requireCaller,
	requireMembership,
} from "@/middlewares/auth/workspace-guards";
import { wsIdParamSchema } from "@/modules/workspace/workspace.schema";
import { JwtService, ZodEngine } from "@/services";
import { ReportController } from "./report.controller";
import {
	downloadQuerySchema,
	draftBodySchema,
	draftQuerySchema,
	editBodySchema,
	listQuerySchema,
	presignBodySchema,
	reportIdParamSchema,
	reviewBodySchema,
	reviewQuerySchema,
} from "./report.schema";

/**
 * @info - Mounted at /reports (E5 to E11). No `:wsId`: the Workspace comes from the period or the
 * report row, then resolveOrNotFound, then ReportAccess (D19). Zod runs before any database read,
 * so a bad body from a stranger gets 400 and learns nothing. Specific paths before `/:id`.
 */
export const reportRouter = new Hono({ strict: true });
const controller = ReportController.getInstance();
const jwtService = JwtService.getInstance();
const zodEngine = ZodEngine.getInstance();
const auth = [jwtService.validateToken, requireCaller] as const;
const byId = [...auth, zodEngine.validate.params(reportIdParamSchema)] as const;

reportRouter.get(
	"/",
	...auth,
	zodEngine.validate.query(listQuerySchema),
	controller.list,
);
reportRouter.get(
	"/draft",
	...auth,
	zodEngine.validate.query(draftQuerySchema),
	controller.getDraft,
);
reportRouter.patch(
	"/draft",
	...auth,
	zodEngine.validate.body(draftBodySchema, { log: false }),
	controller.saveDraft,
);
reportRouter.post(
	"/attachments/presign",
	...auth,
	zodEngine.validate.body(presignBodySchema, { log: false }),
	controller.presign,
);
reportRouter.get(
	"/:id/attachments/download",
	...byId,
	zodEngine.validate.query(downloadQuerySchema),
	controller.download,
);
reportRouter.get("/:id", ...byId, controller.read);
reportRouter.patch(
	"/:id",
	...byId,
	zodEngine.validate.body(editBodySchema, { log: false }),
	controller.edit,
);
reportRouter.delete("/:id", ...byId, controller.remove);
reportRouter.post("/:id/submit", ...byId, controller.submit);
/* @info - review-decisions: jwt, caller, Zod params and body, then ReportAccess.assertDecide in the service. */
reportRouter.post(
	"/:id/review",
	...byId,
	zodEngine.validate.body(reviewBodySchema, { log: false }),
	controller.review,
);

/**
 * @info - Mounted at /workspaces/:wsId/reports (D3). The guards run in the same order as the Space
 * routes: token, caller, params, membership (404 for a stranger), then the role scope in the service.
 */
export const workspaceReportRouter = new Hono({ strict: true });
const workspaceScope = [
	jwtService.validateToken,
	requireCaller,
	zodEngine.validate.params(wsIdParamSchema),
	requireMembership,
	zodEngine.validate.query(reviewQuerySchema),
] as const;

workspaceReportRouter.get("/", ...workspaceScope, controller.listForReview);
