import type { Context } from "hono";
import { StatusCodes } from "http-status-codes";
import { sendSuccessResponse } from "@/helpers/response";
import { validatedBody } from "@/helpers/validated";
import { callerId } from "@/middlewares/auth/workspace-guards";
import type { ExportBody } from "./export.schema";
import { ExportService } from "./export.service";

const quiet = { log: false } as const;
const params = (c: Context) =>
	(
		c.req as unknown as {
			valid: (t: "param") => { wsId: string; exportId?: string };
		}
	).valid("param");

export class ExportController {
	private static instance: ExportController;
	private readonly service = ExportService.getInstance();
	static getInstance() {
		if (!this.instance) this.instance = new ExportController();
		return this.instance;
	}
	private constructor() {}

	request = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.request(
				callerId(c),
				Number(params(c).wsId),
				validatedBody<ExportBody>(c),
				new Date(),
			),
			StatusCodes.ACCEPTED,
			quiet,
		);

	status = async (c: Context) => {
		const p = params(c);
		return sendSuccessResponse(
			c,
			await this.service.status(
				callerId(c),
				Number(p.wsId),
				p.exportId as string,
			),
			StatusCodes.OK,
			quiet,
		);
	};

	download = async (c: Context) => {
		const p = params(c);
		return sendSuccessResponse(
			c,
			await this.service.download(
				callerId(c),
				Number(p.wsId),
				p.exportId as string,
				new Date(),
			),
			StatusCodes.OK,
			quiet,
		);
	};
}
