import { Hono } from "hono";
import { requireCaller } from "@/middlewares/auth/workspace-guards";
import { JwtService, ZodEngine } from "@/services";
import { TaskController } from "./task.controller";
import {
	createBodySchema,
	listQuerySchema,
	moveBodySchema,
	reportTaskBodySchema,
	taskIdParamSchema,
} from "./task.schema";

const controller = TaskController.getInstance();
const jwtService = JwtService.getInstance();
const zodEngine = ZodEngine.getInstance();
const auth = [jwtService.validateToken, requireCaller] as const;

/**
 * @info - Mounted at /tasks. Guards: `jwt.validateToken`, `requireCaller`, Zod, then the
 * Workspace membership, the view rule and the party or assignee rule in TaskService.
 */
export const taskRouter = new Hono({ strict: true });
taskRouter.get(
	"/",
	...auth,
	zodEngine.validate.query(listQuerySchema),
	controller.list,
);
taskRouter.post(
	"/",
	...auth,
	zodEngine.validate.body(createBodySchema, { log: false }),
	controller.create,
);
taskRouter.patch(
	"/:id",
	...auth,
	zodEngine.validate.params(taskIdParamSchema),
	zodEngine.validate.body(moveBodySchema, { log: false }),
	controller.move,
);
taskRouter.delete(
	"/:id",
	...auth,
	zodEngine.validate.params(taskIdParamSchema),
	controller.remove,
);

/** @info - Mounted at /reports/:id/tasks. A reviewer raises a follow-up from a report. */
export const reportTaskRouter = new Hono({ strict: true });
reportTaskRouter.post(
	"/",
	...auth,
	zodEngine.validate.params(taskIdParamSchema),
	zodEngine.validate.body(reportTaskBodySchema, { log: false }),
	controller.createFromReport,
);
