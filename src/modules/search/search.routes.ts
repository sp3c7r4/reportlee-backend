import type { Context } from "hono";
import { Hono } from "hono";
import { StatusCodes } from "http-status-codes";
import { z } from "zod";
import { sendSuccessResponse } from "@/helpers/response";
import {
	requireCaller,
	requireMembership,
} from "@/middlewares/auth/workspace-guards";
import { wsIdParamSchema } from "@/modules/workspace/workspace.schema";
import { JwtService, ZodEngine } from "@/services";
import { SearchService } from "./search.service";

const jwtService = JwtService.getInstance();
const zodEngine = ZodEngine.getInstance();

export const searchQuerySchema = z.object({
	q: z
		.string("Type at least 2 characters.")
		.trim()
		.min(2, "Type at least 2 characters.")
		.max(100, "Use 100 characters or fewer."),
	limit: z.coerce.number().int().min(1).max(50).default(20),
});
type SearchQuery = z.infer<typeof searchQuerySchema>;

/**
 * @info - Mounted at /workspaces/:wsId/search. Guards in order: jwt, caller, Zod params,
 * membership (404 for a stranger), Zod query. The scope by role is in the service SQL.
 */
export const searchRouter = new Hono({ strict: true });
searchRouter.get(
	"/",
	jwtService.validateToken,
	requireCaller,
	zodEngine.validate.params(wsIdParamSchema),
	requireMembership,
	zodEngine.validate.query(searchQuerySchema),
	async (c: Context) => {
		const query = (
			c.req as unknown as { valid: (t: "query") => SearchQuery }
		).valid("query");
		const data = await SearchService.getInstance().search(
			c.get("caller"),
			query.q,
			query.limit,
		);
		/* @info - Quiet: the query text is what a person was looking for, so it stays out of the logs. */
		return sendSuccessResponse(c, data, StatusCodes.OK, { log: false });
	},
);
