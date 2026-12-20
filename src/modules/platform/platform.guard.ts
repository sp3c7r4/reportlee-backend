import { and, eq } from "drizzle-orm";
import type { Context, Next } from "hono";
import { StatusCodes } from "http-status-codes";
import { getDb } from "@/db/postgres.db";
import { user_roles } from "@/db/postgres.schema";
import { sendErrorResponse } from "@/helpers/response/send-response";
import { CacheService } from "@/services/cache.service";
import { PLATFORM_MESSAGES } from "./platform.message";
import { recordPlatformAudit } from "./platform-audit.service";
import {
	HARD_CAP_MS,
	IDLE_TTL,
	type OperatorSession,
	operatorClaim,
	sessionKey,
} from "./platform-auth.service";

/**
 * @info - The one guard for every `/admin` route. The platform role is read from the database on
 * each request (never from the token), so a revoked operator loses access at once. Role first, so a
 * Workspace person gets 403 and not "signed out". Then the operator session: idle 30 minutes,
 * 8 hours at most. Every answer carries `noindex` and `no-store`.
 */
export const requirePlatformAdmin = async (c: Context, next: Next) => {
	c.header("X-Robots-Tag", "noindex, nofollow");
	c.header("Cache-Control", "no-store");

	const userId = Number(c.get("authData")?.id);
	if (!userId) {
		return sendErrorResponse(
			c,
			{ message: "Authentication required." },
			StatusCodes.UNAUTHORIZED,
		);
	}

	const [role] = await getDb()
		.select({ id: user_roles.id })
		.from(user_roles)
		.where(and(eq(user_roles.userId, userId), eq(user_roles.role, "admin")))
		.limit(1);
	if (!role) {
		await recordPlatformAudit({
			action: "admin.denied",
			actorUserId: userId,
			targetType: "route",
			targetId: new URL(c.req.url).pathname,
			ip: c.get("clientMetadata")?.ipAddress,
		});
		return sendErrorResponse(
			c,
			{ message: PLATFORM_MESSAGES.NOT_OPERATOR },
			StatusCodes.FORBIDDEN,
		);
	}

	const cache = CacheService.getInstance();
	const session = await cache.get<OperatorSession>(sessionKey(userId));
	/* @info - The token must be the one minted by the operator sign-in. A dashboard token for the same person has no `op`. */
	const bearer = c.req.header("Authorization")?.split(" ")[1];
	if (
		!session ||
		Date.now() - session.signedInAt > HARD_CAP_MS ||
		operatorClaim(bearer, { accessOnly: true }) !== session.sid
	) {
		/* @info - Only an expired session is cleared here, so a stranger's wrong token cannot end the real one. */
		if (session && Date.now() - session.signedInAt > HARD_CAP_MS)
			await cache.delete(sessionKey(userId));
		return sendErrorResponse(
			c,
			{ message: PLATFORM_MESSAGES.SIGNED_OUT },
			StatusCodes.UNAUTHORIZED,
		);
	}
	await cache.set(sessionKey(userId), session, IDLE_TTL);
	c.set("operatorId", userId);
	await next();
};
