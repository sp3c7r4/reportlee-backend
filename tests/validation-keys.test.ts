/**
 * An unknown key in a strict body is reported under its own name, so a form can show it
 * beside the field. It used to arrive under an empty string.
 */
import "./helpers/app";
import type { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp, call } from "./helpers/app";
import { sessionFor } from "./helpers/auth";
import { resetTestDb, setupTestDb } from "./helpers/db";
import { createTeam } from "./helpers/factories";

describe("validation errors", () => {
	let app: Hono;
	let team: Awaited<ReturnType<typeof createTeam>>;

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});
	beforeEach(async () => {
		await resetTestDb();
		team = await createTeam();
	});

	const create = async (body: unknown) =>
		call(app, "POST", `/workspaces/${team.workspace.id}/spaces`, {
			headers: await sessionFor(team.admin.id),
			body,
		});

	it("keys an unknown field by its own name, never by an empty string", async () => {
		const res = await create({ name: "Ops", extra: true });
		expect(res.status).toBe(400);
		expect(Object.keys(res.error ?? {})).toEqual(["extra"]);
		expect(Object.keys(res.error ?? {})).not.toContain("");
	});

	it("names every unknown field", async () => {
		const res = await create({ name: "Ops", one: 1, two: 2 });
		expect(Object.keys(res.error ?? {}).sort()).toEqual(["one", "two"]);
	});

	it("still keys an ordinary field error by its path", async () => {
		const res = await create({ name: 123 });
		expect(res.status).toBe(400);
		expect(Object.keys(res.error ?? {})).toContain("name");
	});
});
