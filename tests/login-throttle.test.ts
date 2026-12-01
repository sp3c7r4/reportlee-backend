import { describe, expect, it } from "vitest";
import { CodedRateLimitError } from "@/errors/CodedRateLimit";
import {
	LOGIN_LIMIT,
	LOGIN_THROTTLED,
	LoginThrottle,
	type ThrottleStore,
} from "@/modules/auth/login-throttle";

/** @info - Redis stand-in: the real INCRBY counts as a plain integer string, so this does too. */
const memory = (): ThrottleStore & { keys: () => string[] } => {
	const data = new Map<string, number>();
	return {
		incrBy: async (key, amount) => {
			const next = (data.get(key) ?? 0) + amount;
			data.set(key, next);
			return next;
		},
		get: async <T>(key: string) =>
			(data.has(key) ? (data.get(key) as unknown as T) : null) as T | null,
		delete: async (key) => {
			data.delete(key);
		},
		keys: () => [...data.keys()],
	};
};

const spend = async (
	t: LoginThrottle,
	email: string,
	ip: string,
	n: number,
) => {
	for (let i = 0; i < n; i += 1) {
		await t.assertAllowed(email, ip);
		await t.recordFailure(email, ip);
	}
};

describe("login throttle", () => {
	it("allows the first five failures and refuses the sixth attempt with 429 and Retry-After", async () => {
		const t = new LoginThrottle(memory());
		await spend(t, "a@example.com", "1.1.1.1", LOGIN_LIMIT);
		const err = await t
			.assertAllowed("a@example.com", "1.1.1.1")
			.catch((e: unknown) => e);
		expect(err).toBeInstanceOf(CodedRateLimitError);
		expect((err as CodedRateLimitError).status).toBe(429);
		expect((err as CodedRateLimitError).code).toBe(LOGIN_THROTTLED);
		expect((err as CodedRateLimitError).retryAfter).toBeGreaterThan(0);
	});

	it("counts per email and address: another person or another place is not locked out", async () => {
		const t = new LoginThrottle(memory());
		await spend(t, "a@example.com", "1.1.1.1", LOGIN_LIMIT);
		await expect(
			t.assertAllowed("b@example.com", "1.1.1.1"),
		).resolves.toBeUndefined();
		await expect(
			t.assertAllowed("a@example.com", "2.2.2.2"),
		).resolves.toBeUndefined();
	});

	it("treats the email case-insensitively, so a changed case does not reset the count", async () => {
		const t = new LoginThrottle(memory());
		await spend(t, "A@Example.com", "1.1.1.1", LOGIN_LIMIT);
		await expect(
			t.assertAllowed("a@example.com", "1.1.1.1"),
		).rejects.toBeInstanceOf(CodedRateLimitError);
	});

	it("clears the count after a good sign-in", async () => {
		const t = new LoginThrottle(memory());
		await spend(t, "a@example.com", "1.1.1.1", LOGIN_LIMIT - 1);
		await t.reset("a@example.com", "1.1.1.1");
		await spend(t, "a@example.com", "1.1.1.1", LOGIN_LIMIT);
		await expect(
			t.assertAllowed("a@example.com", "1.1.1.1"),
		).rejects.toBeInstanceOf(CodedRateLimitError);
	});

	it("does not increment when it only checks", async () => {
		const store = memory();
		const t = new LoginThrottle(store);
		await t.assertAllowed("a@example.com", "1.1.1.1");
		expect(store.keys()).toEqual([]);
	});

	it("works with an unknown address", async () => {
		const store = memory();
		const t = new LoginThrottle(store);
		await t.recordFailure("a@example.com", undefined);
		expect(store.keys()[0]).toContain(":unknown");
	});
});
