import type { Context } from "hono";
import { StatusCodes } from "http-status-codes";
import { getReader } from "@/db/postgres.db";
import { sendSuccessResponse } from "@/helpers/response";
import type { AuditQuery } from "./audit.schema";
import { listAuditEntries } from "./audit-log.repository";

/**
 * @info - The Admin's read of the Workspace trail. The route guards (jwt, caller, membership,
 * Admin) have already run; the Workspace comes from the resolved caller, never from the URL
 * alone, so the rows are the caller's own Workspace.
 */
export const listAudit = async (c: Context) => {
	const caller = c.get("caller");
	const query = (
		c.req as unknown as { valid: (t: "query") => AuditQuery }
	).valid("query");
	const rows = await listAuditEntries(getReader(), caller.workspaceId, query);
	const data = rows.map((r) => ({
		id: String(r.id),
		action: r.action,
		target: r.target,
		summary: r.summary,
		actorName: r.firstName ? `${r.firstName} ${r.lastName ?? ""}`.trim() : null,
		createdAt: r.createdAt.toISOString(),
	}));
	return sendSuccessResponse(c, data, StatusCodes.OK, { log: false });
};
