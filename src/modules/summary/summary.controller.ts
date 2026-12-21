import type { Context } from "hono";
import { StatusCodes } from "http-status-codes";
import { sendSuccessResponse } from "@/helpers/response";
import type { Caller } from "@/modules/membership/membership.service";
import type { SummaryListQuery } from "./summary.schema";
import { SummaryService } from "./summary.service";

const quiet = { log: false } as const;
const caller = (c: Context) => c.get("caller") as Caller;
const valid = <T>(c: Context, target: "query" | "param") =>
	(c.req as unknown as { valid: (t: string) => T }).valid(target);
const idOf = (c: Context) => Number(valid<{ id: string }>(c, "param").id);

export class SummaryController {
	private static instance: SummaryController;
	private readonly service = SummaryService.getInstance();
	static getInstance() {
		if (!this.instance) this.instance = new SummaryController();
		return this.instance;
	}
	private constructor() {}

	list = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.list(caller(c), valid<SummaryListQuery>(c, "query")),
			StatusCodes.OK,
			quiet,
		);

	read = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.get(caller(c), idOf(c)),
			StatusCodes.OK,
			quiet,
		);

	regenerate = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.service.regenerate(caller(c), idOf(c)),
			StatusCodes.ACCEPTED,
			quiet,
		);
}
