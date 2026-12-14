import type { Context } from "hono";
import { StatusCodes } from "http-status-codes";
import { sendSuccessResponse } from "@/helpers/response";
import { validatedBody } from "@/helpers/validated";
import { callerId } from "@/middlewares/auth/workspace-guards";
import type {
	CreateBody,
	MoveBody,
	ReportTaskBody,
	TaskListQuery,
} from "./task.schema";
import { TaskService } from "./task.service";

const quiet = { log: false } as const;
const param = (c: Context) =>
	Number(
		(c.req as unknown as { valid: (t: "param") => { id: string } }).valid(
			"param",
		).id,
	);
const query = (c: Context) =>
	(c.req as unknown as { valid: (t: "query") => TaskListQuery }).valid("query");

export class TaskController {
	private static instance: TaskController;
	private readonly service = TaskService.getInstance();
	static getInstance() {
		if (!this.instance) this.instance = new TaskController();
		return this.instance;
	}
	private constructor() {}

	list = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.list(callerId(c), query(c)),
			StatusCodes.OK,
			quiet,
		);

	create = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.create(callerId(c), validatedBody<CreateBody>(c)),
			StatusCodes.CREATED,
			quiet,
		);

	createFromReport = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.createFromReport(
				callerId(c),
				param(c),
				validatedBody<ReportTaskBody>(c),
			),
			StatusCodes.CREATED,
			quiet,
		);

	move = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.move(
				callerId(c),
				param(c),
				validatedBody<MoveBody>(c),
				new Date(),
			),
			StatusCodes.OK,
			quiet,
		);

	remove = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.remove(callerId(c), param(c)),
			StatusCodes.OK,
			quiet,
		);
}
