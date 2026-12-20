import { TTL } from "@/constants/ttl.constant";
import { CodedRateLimitError } from "@/errors/CodedRateLimit";

/** @info - The part of the cache the throttle needs, so a test can hold it in memory. */
export interface ThrottleStore {
	incrBy(key: string, amount: number, ttl?: number): Promise<number>;
	get<T>(key: string): Promise<T | null>;
	delete(key: string): Promise<void>;
}

export const LOGIN_LIMIT = 5;
export const LOGIN_WINDOW = TTL.IN_15_MINUTES;
export const LOGIN_THROTTLED = "LOGIN_THROTTLED";
export const LOGIN_THROTTLED_MESSAGE =
	"Too many sign-in attempts. Wait a few minutes and try again.";

/**
 * @info - Brute-force guard for password sign-in (security-hygiene D1). Failures are counted per
 * email and address for 15 minutes. After 5 the next attempt is refused with 429 and a
 * Retry-After before the password is looked at, so a guess costs the attacker the same whether
 * it is right or wrong. A good sign-in clears the count. The key holds the email as typed after
 * lower-casing; it is a cache key, not a log line, and it expires with the window.
 */
export class LoginThrottle {
	constructor(
		private readonly store: ThrottleStore,
		private readonly limit: number = LOGIN_LIMIT,
	) {}

	private key = (email: string, ip: string | undefined) =>
		`login:fail:${email.toLowerCase()}:${ip ?? "unknown"}`;

	/** @info - Throws the 429 when the limit is already spent. Reads, never increments. */
	assertAllowed = async (email: string, ip: string | undefined) => {
		const failures = await this.store.get<number>(this.key(email, ip));
		if (failures !== null && Number(failures) >= this.limit) {
			throw new CodedRateLimitError(
				LOGIN_THROTTLED_MESSAGE,
				LOGIN_THROTTLED,
				LOGIN_WINDOW,
			);
		}
	};

	recordFailure = async (email: string, ip: string | undefined) => {
		await this.store.incrBy(this.key(email, ip), 1, LOGIN_WINDOW);
	};

	reset = async (email: string, ip: string | undefined) => {
		await this.store.delete(this.key(email, ip));
	};
}
