import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { StatusCodes } from "http-status-codes";
import { sendErrorResponse } from "@/helpers/response/send-response";

const MB = 1024 * 1024;

/* @info - The only large bodies are the legacy multipart routes (file upload, avatar, onboarding photo).
 * Direct to S3 uploads never reach the API. Everything else is JSON and a real Report is far under 1 MB. */
const FILE_ROUTES = /^\/api\/v1\/(upload\/?|user\/(avatar|onboard)\/?)$/;

const tooLarge = (c: Parameters<MiddlewareHandler>[0]) =>
	sendErrorResponse(
		c,
		{ message: "That request is too large." },
		StatusCodes.REQUEST_TOO_LONG,
	);

const jsonLimit = bodyLimit({ maxSize: 1 * MB, onError: tooLarge });
const fileLimit = bodyLimit({ maxSize: 10 * MB, onError: tooLarge });

/** @info - Runs first, before auth, Zod or any query, so an anonymous 2 MB body costs nothing. */
export const requestSizeLimit: MiddlewareHandler = (c, next) =>
	FILE_ROUTES.test(c.req.path) ? fileLimit(c, next) : jsonLimit(c, next);

/** @info - HSTS is ignored on plain HTTP, so sending it locally is harmless. No `preload` on purpose. */
export const baselineHeaders: MiddlewareHandler = secureHeaders({
	strictTransportSecurity: "max-age=31536000; includeSubDomains",
	xContentTypeOptions: "nosniff",
	xFrameOptions: "DENY",
	referrerPolicy: "no-referrer",
	crossOriginResourcePolicy: "same-site",
});

/** @info - An answer to a signed-in request is personal. Done here, not in the token guard, so no route can forget it. */
export const noStoreWhenAuthenticated: MiddlewareHandler = async (c, next) => {
	await next();
	if (c.req.header("Authorization")) c.header("Cache-Control", "no-store");
};
