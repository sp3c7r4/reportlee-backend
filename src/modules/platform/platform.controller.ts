import type { Context } from "hono";
import { StatusCodes } from "http-status-codes";
import { throwUnauthorizedError } from "@/helpers/errors/throw-errors";
import { grabUserIdFromAuthId } from "@/helpers/id-generators";
import { sendSuccessResponse } from "@/helpers/response";
import { validatedBody } from "@/helpers/validated";
import { JwtService } from "@/services";
import { listPlatformAudit } from "./platform-audit.service";
import { PlatformAuthService } from "./platform-auth.service";
import { PlatformOperatorsService } from "./platform-operators.service";

/* @info - Bodies hold passwords and codes: never logged. */
const quiet = { log: false } as const;
const meta = (c: Context) =>
	(c.get("clientMetadata") ?? {}) as {
		ipAddress?: string;
		userAgent?: string;
		location?: string;
	};
const query = <T>(c: Context): T =>
	(c.req as unknown as { valid: (t: "query") => T }).valid("query");

export class PlatformController {
	private static instance: PlatformController;
	static getInstance() {
		if (!this.instance) this.instance = new PlatformController();
		return this.instance;
	}
	private readonly auth = PlatformAuthService.getInstance();
	private readonly operators = PlatformOperatorsService.getInstance();
	private readonly jwt = JwtService.getInstance();
	private constructor() {}

	private operatorId = (c: Context) => Number(c.get("operatorId"));

	/** @info - The user a refresh token belongs to. A bad token is a 401, not a 500. */
	private userOf = (refreshToken: string) => {
		try {
			const { authId } = this.jwt.verifyToken(refreshToken);
			return Number(grabUserIdFromAuthId(authId));
		} catch {
			return throwUnauthorizedError("Invalid refresh token.");
		}
	};

	login = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.auth.login(validatedBody(c), meta(c)),
			StatusCodes.OK,
			quiet,
		);

	verify = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.auth.verify(validatedBody(c), meta(c)),
			StatusCodes.OK,
			quiet,
		);

	refresh = async (c: Context) => {
		const { refreshToken } = validatedBody<{ refreshToken: string }>(c);
		const data = await this.auth.refresh(
			this.userOf(refreshToken),
			refreshToken,
		);
		return sendSuccessResponse(c, data, StatusCodes.OK, quiet);
	};

	logout = async (c: Context) => {
		const { refreshToken } = validatedBody<{ refreshToken: string }>(c);
		await this.auth.logout(
			this.userOf(refreshToken),
			refreshToken,
			meta(c).ipAddress,
		);
		return sendSuccessResponse(c, { ok: true }, StatusCodes.OK, quiet);
	};

	me = async (c: Context) => {
		const list = await this.operators.list();
		const me = list.find((o) => o.id === String(this.operatorId(c)));
		return sendSuccessResponse(
			c,
			{ operator: me ?? null },
			StatusCodes.OK,
			quiet,
		);
	};

	listOperators = async (c: Context) =>
		sendSuccessResponse(c, await this.operators.list(), StatusCodes.OK, quiet);

	grant = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.operators.grant(
				this.operatorId(c),
				validatedBody<{ email: string }>(c).email,
				meta(c).ipAddress,
			),
			StatusCodes.OK,
			quiet,
		);

	revoke = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.operators.revoke(
				this.operatorId(c),
				Number(c.req.param("userId")),
				meta(c).ipAddress,
			),
			StatusCodes.OK,
			quiet,
		);

	audit = async (c: Context) => {
		const q = query<{ cursor?: string; limit?: number }>(c);
		return sendSuccessResponse(
			c,
			await listPlatformAudit(q.cursor ? Number(q.cursor) : undefined, q.limit),
			StatusCodes.OK,
			quiet,
		);
	};
}
