import { Hono } from "hono";
import { requireCaller } from "@/middlewares/auth/workspace-guards";
import { JwtService, ZodEngine } from "@/services";
import { AssistantController } from "./assistant.controller";
import { askBodySchema, draftBodySchema } from "./assistant.schema";

/**
 * @info - Mounted at /assistant. The Workspace comes from the body and is checked against the
 * caller's Membership in the service, so a stranger learns nothing before Zod answers.
 */
export const assistantRouter = new Hono({ strict: true });
const controller = AssistantController.getInstance();
const jwtService = JwtService.getInstance();
const zodEngine = ZodEngine.getInstance();
const auth = [jwtService.validateToken, requireCaller] as const;

assistantRouter.post(
	"/draft",
	...auth,
	zodEngine.validate.body(draftBodySchema, { log: false }),
	controller.draft,
);

assistantRouter.post(
	"/ask",
	...auth,
	zodEngine.validate.body(askBodySchema, { log: false }),
	controller.ask,
);

assistantRouter.post(
	"/chat",
	...auth,
	zodEngine.validate.body(askBodySchema, { log: false }),
	controller.stream,
);
