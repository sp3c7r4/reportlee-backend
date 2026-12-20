import {
	createHash,
	randomBytes,
	randomInt,
	timingSafeEqual,
} from "node:crypto";
import { and, eq } from "drizzle-orm";
import { TTL } from "@/constants";
import { getDb } from "@/db/postgres.db";
import { user_roles } from "@/db/postgres.schema";
import { throwUnauthorizedError } from "@/helpers/errors/throw-errors";
import type { IJwtPayload } from "@/interfaces";
import { AuthService } from "@/modules/auth/auth.service";
import { LoginThrottle } from "@/modules/auth/login-throttle";
import { users } from "@/modules/user/user.model";
import { CacheService } from "@/services/cache.service";
import { EncryptionService } from "@/services/encryption.service";
import { JwtService } from "@/services/jwt.service";
import { EmailQueueService } from "@/services/queues/email.queue.service";
import { PLATFORM_MESSAGES } from "./platform.message";
import { recordPlatformAudit } from "./platform-audit.service";

/** @info - Constants from `platform-admin-console` D3 and D5. */
export const CODE_TTL = 10 * 60;
export const CODE_ATTEMPTS = 5;
export const IDLE_TTL = 30 * 60;
export const HARD_CAP_MS = 8 * 60 * 60 * 1000;

const challengeKey = (token: string) => `admin:challenge:${token}`;
export const sessionKey = (userId: number) => `admin:sess:${userId}`;
const hashCode = (code: string) => createHash("sha256").update(code).digest();

interface Challenge {
	/** @info - null for a decoy: it expires and counts attempts like a real one, so nobody can tell them apart. */
	userId: number | null;
	codeHash: string | null;
	attempts: number;
}

export interface OperatorSession {
	signedInAt: number;
	/** @info - Random per sign-in. Operator tokens carry it as `op`, so a dashboard token for the same person never opens /admin. */
	sid: string;
}

/** @info - Codes issued per email per window. Past it the answer is a decoy, so the inbox cannot be flooded. */
const ISSUE_LIMIT = 5;
/** @info - Wrong-password limit per email across every address. Higher than the per-address one so it is no easy lockout. */
const EMAIL_LIMIT = 20;
const ANY_ADDRESS = "*";

const triesKey = (token: string) => `admin:tries:${token}`;
const issueKey = (email: string) => `admin:issue:${email}`;

/** @info - The `op` claim of a token, or null when it is not an operator token or not valid. */
export const operatorClaim = (
	token: string | undefined,
	options: { accessOnly?: boolean } = {},
): string | null => {
	if (!token) return null;
	try {
		const payload = JwtService.getInstance().verifyToken<
			IJwtPayload & { op?: string; refreshId?: string }
		>(token);
		/* @info - A refresh token carries `refreshId` and lives 7 days. It must never pass as the Bearer for /admin. */
		if (options.accessOnly && payload.refreshId) return null;
		return typeof payload.op === "string" ? payload.op : null;
	} catch {
		return null;
	}
};

export class PlatformAuthService {
	private static instance: PlatformAuthService;
	static getInstance() {
		if (!this.instance) this.instance = new PlatformAuthService();
		return this.instance;
	}

	private readonly cache = CacheService.getInstance();
	private readonly enc = EncryptionService.getInstance();
	private readonly auth = AuthService.getInstance();
	private readonly throttle = new LoginThrottle(this.cache);
	private readonly emailThrottle = new LoginThrottle(this.cache, EMAIL_LIMIT);
	private readonly jwt = JwtService.getInstance();
	/* @info - A real hash to compare against when the account is missing, so a miss costs the same time as a wrong password. */
	private dummyHash: Promise<string> | null = null;
	private constructor() {}

	private newToken = () => randomBytes(32).toString("hex");

	private findOperator = async (email: string) => {
		const [user] = await getDb()
			.select()
			.from(users)
			.where(eq(users.email, email))
			.limit(1);
		if (!user) return null;
		const [role] = await getDb()
			.select({ id: user_roles.id })
			.from(user_roles)
			.where(and(eq(user_roles.userId, user.id), eq(user_roles.role, "admin")))
			.limit(1);
		return { user: user as any, isOperator: Boolean(role) };
	};

	/** @info - Step one. The answer never says whether the email, the password or the role was the problem. */
	login = async (
		input: { email: string; password: string },
		meta: { ipAddress?: string },
	) => {
		const email = input.email.toLowerCase();
		await this.throttle.assertAllowed(email, meta.ipAddress);
		await this.emailThrottle.assertAllowed(email, ANY_ADDRESS);

		const found = await this.findOperator(email);
		const user = found?.user;
		if (!this.dummyHash)
			this.dummyHash = this.enc.hash(randomBytes(16).toString("hex"));
		const hash = user?.passwordHash ?? (await this.dummyHash);
		const passwordOk = await this.enc.compare(input.password, hash);
		const wouldSend =
			Boolean(found?.isOperator) &&
			passwordOk &&
			!user.deletedAt &&
			!user.suspendedAt &&
			Boolean(user.passwordHash);
		/* @info - Counted only when a code would really go out, so a stranger's wrong guesses cannot use up the operator's allowance. */
		const ok =
			wouldSend &&
			(await this.cache.incrBy(issueKey(email), 1, TTL.IN_15_MINUTES)) <=
				ISSUE_LIMIT;

		const challengeToken = this.newToken();
		if (!ok) {
			await this.throttle.recordFailure(email, meta.ipAddress);
			await this.emailThrottle.recordFailure(email, ANY_ADDRESS);
			await recordPlatformAudit({
				action: "admin.signin_failed",
				attemptedEmail: email,
				ip: meta.ipAddress,
			});
			await this.cache.set(
				challengeKey(challengeToken),
				{ userId: null, codeHash: null, attempts: 0 } satisfies Challenge,
				CODE_TTL,
			);
			return { challengeToken, expiresInSeconds: CODE_TTL };
		}

		const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
		await this.cache.set(
			challengeKey(challengeToken),
			{
				userId: user.id,
				codeHash: hashCode(code).toString("hex"),
				attempts: 0,
			} satisfies Challenge,
			CODE_TTL,
		);
		EmailQueueService.getInstance().add(
			"verify-otp" as any,
			{
				message: { to: email, subject: "Your operator sign-in code" },
				template: "verify-otp" as any,
				locals: {
					otp: code,
					name: user.firstName,
					expiryMinutes: CODE_TTL / 60,
					timestamp: new Date().toISOString(),
					ipAddress: meta.ipAddress,
				},
			} as any,
		);
		return { challengeToken, expiresInSeconds: CODE_TTL };
	};

	/** @info - Step two. Five tries per challenge, counted atomically so parallel guesses cannot beat the limit. */
	verify = async (
		input: { challengeToken: string; code: string },
		meta: { userAgent?: string; ipAddress?: string; location?: string },
	) => {
		const key = challengeKey(input.challengeToken);
		/* @info - An unknown token creates no counter key. */
		if (!(await this.cache.get(key)))
			throwUnauthorizedError(PLATFORM_MESSAGES.CODE_EXPIRED);
		const tries = await this.cache.incrBy(
			triesKey(input.challengeToken),
			1,
			CODE_TTL,
		);
		if (tries > CODE_ATTEMPTS) {
			await this.cache.delete(key);
			throwUnauthorizedError(PLATFORM_MESSAGES.INVALID_CODE);
		}
		const challenge = await this.cache.get<Challenge>(key);
		if (!challenge) throwUnauthorizedError(PLATFORM_MESSAGES.CODE_EXPIRED);
		const c = challenge as Challenge;

		const match =
			c.userId !== null &&
			c.codeHash !== null &&
			timingSafeEqual(hashCode(input.code), Buffer.from(c.codeHash, "hex"));

		if (!match) {
			if (tries >= CODE_ATTEMPTS) await this.cache.delete(key);
			throwUnauthorizedError(PLATFORM_MESSAGES.INVALID_CODE);
		}

		/* @info - Single use and atomic: only the request that removes the challenge may sign in. */
		const taken = await this.cache.take<Challenge>(key);
		if (!taken) return throwUnauthorizedError(PLATFORM_MESSAGES.CODE_EXPIRED);
		const [found] = await getDb()
			.select()
			.from(users)
			.where(eq(users.id, c.userId as number))
			.limit(1);
		const [role] = await getDb()
			.select({ id: user_roles.id })
			.from(user_roles)
			.where(
				and(
					eq(user_roles.userId, c.userId as number),
					eq(user_roles.role, "admin"),
				),
			)
			.limit(1);
		if (
			!found ||
			!role ||
			(found as any).suspendedAt ||
			(found as any).deletedAt
		) {
			return throwUnauthorizedError(PLATFORM_MESSAGES.CODE_EXPIRED);
		}
		const user = found;

		const session = await this.auth.startSession(user as any, meta);
		const sid = randomBytes(16).toString("hex");
		const tokens = this.bind(
			(session as any).accessToken,
			(session as any).refreshToken,
			sid,
		);
		await this.cache.set(
			sessionKey(user.id),
			{ signedInAt: Date.now(), sid } satisfies OperatorSession,
			IDLE_TTL,
		);
		await this.throttle.reset(user.email.toLowerCase(), meta.ipAddress);
		await recordPlatformAudit({
			action: "admin.signin",
			actorUserId: user.id,
			ip: meta.ipAddress,
		});
		return {
			...tokens,
			operator: {
				id: String(user.id),
				name: `${user.firstName} ${user.lastName}`.trim(),
				email: user.email,
			},
		};
	};

	/**
	 * @info - Turns a normal token pair into an operator pair by adding the `op` claim. The refresh
	 * token keeps its id, so the cache entry that makes it valid is untouched.
	 */
	private bind = (_access: string, refreshToken: string, sid: string) => {
		const {
			iat: _i,
			exp: _e,
			iss: _s,
			...payload
		} = this.jwt.verifyToken<
			IJwtPayload & { iat?: number; exp?: number; iss?: string; op?: string }
		>(refreshToken);
		return {
			accessToken: this.jwt.generateTokenFromPayload(
				{ authId: payload.authId, op: sid },
				TTL.IN_30_MINUTES,
			),
			refreshToken: this.jwt.generateTokenFromPayload(
				{ ...payload, op: sid },
				TTL.IN_7_DAYS,
			),
		};
	};

	/** @info - Refresh only for an operator refresh token, and only while the operator session is alive, so the 8 hour cap and the idle limit hold. */
	refresh = async (userId: number, refreshToken: string) => {
		const session = await this.cache.get<OperatorSession>(sessionKey(userId));
		if (
			!session ||
			Date.now() - session.signedInAt > HARD_CAP_MS ||
			operatorClaim(refreshToken) !== session.sid
		) {
			throwUnauthorizedError(PLATFORM_MESSAGES.SESSION_ENDED);
		}
		const next = await this.auth.refresh(refreshToken);
		return this.bind(
			next.accessToken,
			next.refreshToken,
			(session as OperatorSession).sid,
		);
	};

	/** @info - Acts only on an operator session. Another person's dashboard token cannot end it or write a sign-out line. */
	logout = async (userId: number, refreshToken: string, ip?: string) => {
		const session = await this.cache.get<OperatorSession>(sessionKey(userId));
		if (!session || operatorClaim(refreshToken) !== session.sid) return;
		await this.auth.logout(refreshToken);
		await this.cache.delete(sessionKey(userId));
		await recordPlatformAudit({
			action: "admin.signout",
			actorUserId: userId,
			ip,
		});
	};
}
