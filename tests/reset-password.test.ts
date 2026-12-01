/**
 * POST /auth/reset-password: the new password may be set only with the session the forgot-password
 * flow hands out AFTER the emailed code was verified. An ordinary signed-in session, and the
 * session issued before the code was entered, must both be refused (reset-password-guard).
 */
import "./helpers/app";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/postgres.db";
import { users } from "@/db/postgres.schema";
import { buildApp, call } from "./helpers/app";
import { sessionFor } from "./helpers/auth";
import { resetTestDb, setupTestDb } from "./helpers/db";
import { createUser } from "./helpers/factories";

const OLD_HASH = "old-hash-that-is-not-a-real-hash";

describe("reset password guard", () => {
	let app: Hono;
	let userId: number;

	const reset = async (
		headers: Record<string, string>,
		body: unknown = { password: "A-new-password-1" },
	) => call(app, "POST", "/auth/reset-password", { headers, body });
	const hash = async () =>
		(
			await getDb()
				.select({ h: users.passwordHash })
				.from(users)
				.where(eq(users.id, userId))
		)[0]?.h;

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});
	beforeEach(async () => {
		await resetTestDb();
		userId = (await createUser({ passwordHash: OLD_HASH })).id;
	});

	it("refuses an ordinary signed-in session, with no code and no current password", async () => {
		const res = await reset(await sessionFor(userId));
		expect(res.status).toBe(403);
		expect(await hash()).toBe(OLD_HASH);
	});

	it("refuses the session issued before the code was entered, as a refusal and not a server error", async () => {
		const res = await reset(
			await sessionFor(userId, {
				action: "forgot_password",
				omitId: true,
				otpId: "otp:pending",
			}),
		);
		expect(res.status).toBe(403);
		expect(await hash()).toBe(OLD_HASH);
	});

	it("refuses a verified-looking session that still carries an unspent code", async () => {
		const res = await reset(
			await sessionFor(userId, {
				action: "forgot_password",
				otpId: "otp:pending",
			}),
		);
		expect(res.status).toBe(403);
		expect(await hash()).toBe(OLD_HASH);
	});

	it("accepts the session issued after the code was verified, and changes the password", async () => {
		const res = await reset(
			await sessionFor(userId, { action: "forgot_password" }),
		);
		expect(res.status).toBe(200);
		const now = await hash();
		expect(now).not.toBe(OLD_HASH);
		expect(now).not.toContain("A-new-password-1");
	});

	it("spends the reset session: the same token cannot reset twice", async () => {
		const headers = await sessionFor(userId, { action: "forgot_password" });
		expect((await reset(headers)).status).toBe(200);
		const again = await reset(headers, { password: "Another-password-2" });
		expect(again.status).toBe(401);
	});

	it("still validates the body: a short or missing password is a 400, and the password is unchanged", async () => {
		const headers = await sessionFor(userId, { action: "forgot_password" });
		expect((await reset(headers, { password: "short" })).status).toBe(400);
		expect((await reset(headers, {})).status).toBe(400);
		expect(await hash()).toBe(OLD_HASH);
	});

	it("refuses a request with no token", async () => {
		const res = await call(app, "POST", "/auth/reset-password", {
			body: { password: "A-new-password-1" },
		});
		expect(res.status).toBe(401);
	});
});
