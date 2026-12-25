import type { Context } from "hono";
import { StatusCodes } from "http-status-codes";
import { sendSuccessResponse } from "@/helpers/response";
import { validatedBody } from "@/helpers/validated";
import type { Caller } from "@/modules/membership/membership.service";
import type {
	CheckBody,
	CorrectionBody,
	ListQuery,
	PhotoPresignBody,
	PhotoQuery,
} from "./attendance.schema";
import { AttendanceService } from "./attendance.service";

const quiet = { log: false } as const;
const caller = (c: Context) => c.get("caller") as Caller;
const valid = <T>(c: Context, target: "query" | "param") =>
	(c.req as unknown as { valid: (t: string) => T }).valid(target);

export class AttendanceController {
	private static instance: AttendanceController;
	private readonly service = AttendanceService.getInstance();
	static getInstance() {
		if (!this.instance) this.instance = new AttendanceController();
		return this.instance;
	}
	private constructor() {}

	presign = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.presignPhoto(
				caller(c),
				validatedBody<PhotoPresignBody>(c),
			),
			StatusCodes.OK,
			quiet,
		);

	checkIn = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.checkIn(caller(c), validatedBody<CheckBody>(c)),
			StatusCodes.CREATED,
			quiet,
		);

	checkOut = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.checkOut(caller(c), validatedBody<CheckBody>(c)),
			StatusCodes.OK,
			quiet,
		);

	mine = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.mine(caller(c), valid<ListQuery>(c, "query")),
			StatusCodes.OK,
			quiet,
		);

	review = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.review(caller(c), valid<ListQuery>(c, "query")),
			StatusCodes.OK,
			quiet,
		);

	correct = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.correct(
				caller(c),
				Number(valid<{ id: string }>(c, "param").id),
				validatedBody<CorrectionBody>(c),
			),
			StatusCodes.OK,
			quiet,
		);

	photo = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.photoLink(
				caller(c),
				Number(valid<{ id: string }>(c, "param").id),
				valid<PhotoQuery>(c, "query").side,
			),
			StatusCodes.OK,
			quiet,
		);
}
