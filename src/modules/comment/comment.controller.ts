import type { Context } from "hono";
import { StatusCodes } from "http-status-codes";
import { sendSuccessResponse } from "@/helpers/response";
import { validatedBody } from "@/helpers/validated";
import { callerId } from "@/middlewares/auth/workspace-guards";
import type { CommentBody } from "./comment.schema";
import { CommentService } from "./comment.service";

const quiet = { log: false } as const;
const reportId = (c: Context) =>
	Number(
		(c.req as unknown as { valid: (t: "param") => { id: string } }).valid(
			"param",
		).id,
	);

export class CommentController {
	private static instance: CommentController;
	private readonly service = CommentService.getInstance();
	static getInstance() {
		if (!this.instance) this.instance = new CommentController();
		return this.instance;
	}
	private constructor() {}

	list = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.list(callerId(c), reportId(c)),
			StatusCodes.OK,
			quiet,
		);

	post = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.post(
				callerId(c),
				reportId(c),
				validatedBody<CommentBody>(c).body,
			),
			StatusCodes.CREATED,
			quiet,
		);
}
