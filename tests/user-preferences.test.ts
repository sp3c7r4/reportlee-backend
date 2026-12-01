/**
 * Notification categories on the profile (settings-live AC2, AC4): the screen's switches
 * (Decisions, Comments, Tasks, Weekly summaries) are stored on `users.preferences`, through
 * the existing PUT /user/profile, and read back from GET /user/profile.
 */
import "./helpers/auth";
import type { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp, call } from "./helpers/app";
import { sessionFor } from "./helpers/auth";
import { resetTestDb, setupTestDb } from "./helpers/db";
import { createUser } from "./helpers/factories";

describe("user notification categories", () => {
	let app: Hono;
	let userId: number;

	const req = async (method: string, path: string, body?: unknown) =>
		call(app, method, path, { headers: await sessionFor(userId), body });

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});
	beforeEach(async () => {
		await resetTestDb();
		userId = (await createUser()).id;
	});

	it("stores category switches and returns them on the next read", async () => {
		const put = await req("PUT", "/user/profile", {
			preferences: {
				categories: {
					decisions: false,
					comments: true,
					tasks: true,
					summaries: true,
				},
			},
		});
		expect(put.status).toBe(200);

		const read = await req("GET", "/user/profile");
		expect(read.status).toBe(200);
		expect(read.data.user.preferences.categories).toEqual({
			decisions: false,
			comments: true,
			tasks: true,
			summaries: true,
		});
	});

	it("keeps the channel switches when only categories are sent", async () => {
		await req("PUT", "/user/profile", {
			preferences: { notifications: { email: false } },
		});
		await req("PUT", "/user/profile", {
			preferences: { categories: { decisions: false } },
		});
		const read = await req("GET", "/user/profile");
		expect(read.data.user.preferences.notifications.email).toBe(false);
		expect(read.data.user.preferences.categories.decisions).toBe(false);
	});

	it("merges inside a group, so one switch does not wipe the others", async () => {
		await req("PUT", "/user/profile", {
			preferences: { categories: { decisions: false } },
		});
		await req("PUT", "/user/profile", {
			preferences: { categories: { comments: false } },
		});
		const read = await req("GET", "/user/profile");
		expect(read.data.user.preferences.categories).toEqual({
			decisions: false,
			comments: false,
		});
	});

	it("refuses a switch that is not a boolean, and stores nothing for an unknown category", async () => {
		const bad = await req("PUT", "/user/profile", {
			preferences: { categories: { decisions: "no" } },
		});
		expect(bad.status).toBe(400);

		await req("PUT", "/user/profile", {
			preferences: { categories: { security: false, tasks: false } },
		});
		const read = await req("GET", "/user/profile");
		expect(read.data.user.preferences.categories).toEqual({ tasks: false });
	});
});
