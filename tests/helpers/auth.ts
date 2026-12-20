/**
 * Auth helper for route tests. JwtService.validateToken reads the session from CacheService, which
 * is the one seam, so Redis is replaced with an in-memory map. Tokens are real (RS256, the test key).
 *
 * Import this file BEFORE anything that creates a JwtService, so the fake is in place first.
 */
import { CacheService } from "@/services/cache.service";

const store = new Map<string, unknown>();
/* @info - When a key stops existing, in ms. Read through Date.now() so a test can move time with fake timers. A key set with no TTL never expires. */
const expires = new Map<string, number>();
const live = (key: string) => {
	const at = expires.get(key);
	if (at !== undefined && Date.now() >= at) {
		store.delete(key);
		expires.delete(key);
	}
	return store.has(key);
};

const fakeCache = {
	get: async (key: string) => (live(key) ? store.get(key) : null),
	set: async (key: string, value: unknown, ttl?: number) => {
		store.set(key, JSON.parse(JSON.stringify(value)));
		if (ttl) expires.set(key, Date.now() + ttl * 1000);
		else expires.delete(key);
	},
	delete: async (key: string) => {
		store.delete(key);
		expires.delete(key);
	},
	/* @info - Read and remove in one step, like the real one. */
	take: async (key: string) => {
		if (!live(key)) return null;
		const value = store.get(key);
		store.delete(key);
		expires.delete(key);
		return value;
	},
	/* @info - The login throttle counts failures with INCRBY; the fake keeps the number and starts the window on the first hit. */
	incrBy: async (key: string, amount: number, ttl?: number) => {
		const fresh = !live(key);
		const next = Number(fresh ? 0 : store.get(key)) + amount;
		store.set(key, next);
		if (fresh && ttl) expires.set(key, Date.now() + ttl * 1000);
		return next;
	},
	deleteMany: async (keys: string[]) => {
		for (const key of keys) {
			store.delete(key);
			expires.delete(key);
		}
	},
	redis: {
		get: async () => null,
		set: async () => "OK",
		del: async () => 0,
		/* @info - Session sweeps scan for keys; the fake has none. */
		scan: async () => ["0", [] as string[]],
	},
	getConnectionOptions: () => ({ host: "127.0.0.1", port: 6379 }),
};

/* @info - The singleton slot is private; the fake goes straight in. */
(CacheService as unknown as { instance: unknown }).instance = fakeCache;

export interface SessionOptions {
	/** @info - What the cached claim says. Left stale on purpose in one test (D25). */
	emailVerified?: boolean;
	/** @info - Leave the id out to prove a cache entry without one gets 401 (D24). */
	omitId?: boolean;
	/** @info - The flow the session belongs to. Default is a normal sign-in. */
	action?: string;
	/** @info - A code that was issued and not yet spent: set on the session issued before verification. */
	otpId?: string;
}

/** @info - Writes the cache entry validateToken reads and returns the Authorization header. */
export const sessionFor = async (
	userId: number,
	options: SessionOptions = {},
): Promise<{ Authorization: string }> => {
	const { JwtService } = await import("@/services/jwt.service");
	const authId = `auth:${userId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	await fakeCache.set(authId, {
		...(options.omitId ? {} : { id: userId }),
		authId,
		emailVerified: options.emailVerified ?? true,
		action: options.action ?? "authenticate",
		...(options.otpId ? { otpId: options.otpId } : {}),
		isAuthenticated: true,
	});
	const token = JwtService.getInstance().generateToken(authId);
	return { Authorization: `Bearer ${token}` };
};

/**
 * @info - A live operator session: the cache entry /admin reads plus a token carrying the matching `op` claim.
 * `signedInAt` can be moved back to age the session.
 */
export const operatorSessionFor = async (
	userId: number,
	signedInAt: number = Date.now(),
): Promise<{ Authorization: string }> => {
	const { JwtService } = await import("@/services/jwt.service");
	const base = await sessionFor(userId);
	const authId = JwtService.getInstance().verifyToken(
		base.Authorization.split(" ")[1] as string,
	).authId;
	const sid = `sid-${userId}`;
	await fakeCache.set(`admin:sess:${userId}`, { signedInAt, sid }, 1800);
	const token = JwtService.getInstance().generateTokenFromPayload(
		{ authId, op: sid },
		1800,
	);
	return { Authorization: `Bearer ${token}` };
};
