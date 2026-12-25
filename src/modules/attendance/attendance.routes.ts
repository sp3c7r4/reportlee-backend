import { Hono } from "hono";
import {
	requireCaller,
	requireMembership,
} from "@/middlewares/auth/workspace-guards";
import { wsIdParamSchema } from "@/modules/workspace/workspace.schema";
import { JwtService, ZodEngine } from "@/services";
import { AttendanceController } from "./attendance.controller";
import {
	checkBodySchema,
	correctionBodySchema,
	listQuerySchema,
	photoPresignSchema,
	photoQuerySchema,
	recordParamSchema,
} from "./attendance.schema";

const controller = AttendanceController.getInstance();
const jwtService = JwtService.getInstance();
const zodEngine = ZodEngine.getInstance();
const auth = [
	jwtService.validateToken,
	requireCaller,
	zodEngine.validate.params(wsIdParamSchema),
	requireMembership,
] as const;

/**
 * @info - Mounted at /workspaces/:wsId/attendance. Guards: jwt, caller, Zod, `requireMembership`,
 * then the role and Space rule in AttendanceService. A non-member gets 404, Staff on the review
 * list get 403.
 */
export const attendanceRouter = new Hono({ strict: true });
attendanceRouter.post(
	"/photo/presign",
	...auth,
	zodEngine.validate.body(photoPresignSchema, { log: false }),
	controller.presign,
);
attendanceRouter.post(
	"/check-in",
	...auth,
	zodEngine.validate.body(checkBodySchema, { log: false }),
	controller.checkIn,
);
attendanceRouter.post(
	"/check-out",
	...auth,
	zodEngine.validate.body(checkBodySchema, { log: false }),
	controller.checkOut,
);
/* @info - Specific paths before `:id`. */
attendanceRouter.get(
	"/me",
	...auth,
	zodEngine.validate.query(listQuerySchema),
	controller.mine,
);
attendanceRouter.get(
	"/",
	...auth,
	zodEngine.validate.query(listQuerySchema),
	controller.review,
);
attendanceRouter.get(
	"/:id/photo",
	jwtService.validateToken,
	requireCaller,
	zodEngine.validate.params(recordParamSchema),
	requireMembership,
	zodEngine.validate.query(photoQuerySchema),
	controller.photo,
);
attendanceRouter.patch(
	"/:id",
	jwtService.validateToken,
	requireCaller,
	zodEngine.validate.params(recordParamSchema),
	requireMembership,
	zodEngine.validate.body(correctionBodySchema, { log: false }),
	controller.correct,
);
