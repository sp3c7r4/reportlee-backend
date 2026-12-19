import {
	createHash,
	randomBytes,
	randomInt,
	timingSafeEqual,
} from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/postgres.db";
import { user_roles } from "@/db/postgres.schema";
import { throwUnauthorizedError } from "@/helpers/errors/throw-errors";
import { AuthService } from "@/modules/auth/auth.service";
import { LoginThrottle } from "@/modules/auth/login-throttle";
import { users } from "@/modules/user/user.model";
import { CacheService } from "@/services/cache.service";
import { EncryptionService } from "@/services/encryption.service";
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
}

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

		const found = await this.findOperator(email);
		const user = found?.user;
		if (!this.dummyHash)
			this.dummyHash = this.enc.hash(randomBytes(16).toString("hex"));
		const hash = user?.passwordHash ?? (await this.dummyHash);
		const passwordOk = await this.enc.compare(input.password, hash);
		const ok =
			Boolean(found?.isOperator) &&
			passwordOk &&
			!user.deletedAt &&
			!user.suspendedAt &&
			Boolean(user.passwordHash);

		const challengeToken = this.newToken();
		if (!ok) {
			await this.throttle.recordFailure(email, meta.ipAddress);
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

	/** @info - Step two. Five tries, then the challenge is void. */
	verify = async (
		input: { challengeToken: string; code: string },
		meta: { userAgent?: string; ipAddress?: string; location?: string },
	) => {
		const key = challengeKey(input.challengeToken);
		const challenge = await this.cache.get<Challenge>(key);
		if (!challenge) throwUnauthorizedError(PLATFORM_MESSAGES.CODE_EXPIRED);
		const c = challenge as Challenge;

		const attempts = c.attempts + 1;
		const match =
			c.userId !== null &&
			c.codeHash !== null &&
			timingSafeEqual(hashCode(input.code), Buffer.from(c.codeHash, "hex"));

		if (!match) {
			if (attempts >= CODE_ATTEMPTS) await this.cache.delete(key);
			else await this.cache.set(key, { ...c, attempts }, CODE_TTL);
			throwUnauthorizedError(PLATFORM_MESSAGES.INVALID_CODE);
		}

		/* @info - Single use: gone before the session is minted. */
		await this.cache.delete(key);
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
		await this.cache.set(
			sessionKey(user.id),
			{ signedInAt: Date.now() } satisfies OperatorSession,
			IDLE_TTL,
		);
		await this.throttle.reset(user.email.toLowerCase(), meta.ipAddress);
		await recordPlatformAudit({
			action: "admin.signin",
			actorUserId: user.id,
			ip: meta.ipAddress,
		});
		return {
			accessToken: (session as any).accessToken,
			refreshToken: (session as any).refreshToken,
			operator: {
				id: String(user.id),
				name: `${user.firstName} ${user.lastName}`.trim(),
				email: user.email,
			},
		};
	};

	/** @info - Refresh only while the operator session is alive, so the 8 hour cap and the idle limit hold. */
	refresh = async (userId: number, refreshToken: string) => {
		const session = await this.cache.get<OperatorSession>(sessionKey(userId));
		if (!session || Date.now() - session.signedInAt > HARD_CAP_MS) {
			throwUnauthorizedError(PLATFORM_MESSAGES.SESSION_ENDED);
		}
		return this.auth.refresh(refreshToken);
	};

	logout = async (userId: number, refreshToken: string, ip?: string) => {
		await this.auth.logout(refreshToken);
		await this.cache.delete(sessionKey(userId));
		await recordPlatformAudit({
			action: "admin.signout",
			actorUserId: userId,
			ip,
		});
	};
}
