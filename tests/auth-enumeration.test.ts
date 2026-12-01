/**
 * auth-enumeration: sign-in and forgot-password must answer the same way whether or not an email
 * has an account, so the answer never tells a stranger who is registered.
 */
import "./helpers/app";
import type { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EncryptionService } from "@/services/encryption.service";
import { buildApp, call, resetQueue } from "./helpers/app";
import { resetTestDb, setupTestDb } from "./helpers/db";
import { createUser } from "./helpers/factories";

const GOOD = "Right-password-1";

describe("account enumeration", () => {
	let app: Hono;

	const login = (email: string, loginType: string, password?: string) =>
		call(app, "POST", "/auth/login", {
			body: { email, loginType, ...(password ? { password } : {}) },
		});
	const forgot = (email: string) =>
		call(app, "POST", "/auth/forgot-password", { body: { email } });

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});
	beforeEach(async () => {
		await resetTestDb();
		resetQueue();
		await createUser({
			email: "known.person@example.com",
			passwordHash: await EncryptionService.getInstance().hash(GOOD),
		});
	});

	it("answers an unknown email and a wrong password identically for a password sign-in", async () => {
		const unknown = await login(
			"nobody.here@example.com",
			"password",
			"Whatever-pass-1",
		);
		const wrong = await login(
			"known.person@example.com",
			"password",
			"Wrong-password-9",
		);
		expect(unknown.status).toBe(401);
		expect(wrong.status).toBe(401);
		expect(unknown.error).toEqual(wrong.error);
	});

	it("still signs a real person in with the right password", async () => {
		const ok = await login("known.person@example.com", "password", GOOD);
		expect(ok.status).toBe(200);
	});

	it("answers a code sign-in for an unknown email like one for a known email", async () => {
		const unknown = await login("nobody.here@example.com", "otp");
		const known = await login("known.person@example.com", "otp");
		expect(unknown.status).toBe(200);
		expect(known.status).toBe(200);
		expect(Object.keys(unknown.data).sort()).toEqual(
			Object.keys(known.data).sort(),
		);
		expect(unknown.data.message).toBe(known.data.message);
	});

	it("answers forgot-password the same for an unknown and a known email", async () => {
		const unknown = await forgot("nobody.here@example.com");
		const known = await forgot("known.person@example.com");
		expect(unknown.status).toBe(200);
		expect(known.status).toBe(200);
		expect(Object.keys(unknown.data).sort()).toEqual(
			Object.keys(known.data).sort(),
		);
	});

	it("gives the unknown email a token that opens nothing", async () => {
		const unknown = await forgot("nobody.here@example.com");
		const token = unknown.data.accessToken as string;
		for (const [path, body] of [
			["/auth/verify-email", { otp: "123456" }],
			["/auth/reset-password", { password: "A-new-password-1" }],
		] as const) {
			const res = await call(app, "POST", path, {
				headers: { Authorization: `Bearer ${token}` },
				body,
			});
			expect(res.status, path).toBe(401);
		}
	});

	it("throttles an unknown email the same as a known one", async () => {
		const statuses: number[] = [];
		for (let i = 0; i < 6; i += 1) {
			statuses.push(
				(await login("ghost.user@example.com", "password", "Nope-password-1"))
					.status,
			);
		}
		expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
	});
});
