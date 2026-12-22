/**
 * The Assistant over HTTP (assistant-live AC1, AC3, AC5, AC7).
 *
 * The model is not called here: every case below must be answered before a provider is reached,
 * and the test environment has no key, which is itself the missing-key path. The drafting and
 * question paths are exercised live in the browser pass recorded in tasks.md.
 */
import { askBodySchema } from "@/modules/assistant/assistant.schema";
import "./helpers/auth";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/postgres.db";
import { workspaces } from "@/modules/workspace/workspace.model";
import { buildApp, call } from "./helpers/app";
import { sessionFor } from "./helpers/auth";
import { resetTestDb, setupTestDb } from "./helpers/db";
import { createPeriod, createTeam } from "./helpers/factories";

describe("assistant", () => {
	let app: Hono;
	let team: Awaited<ReturnType<typeof createTeam>>;
	let periodId: number;

	const post = async (
		userId: number,
		path: string,
		body: unknown,
		token?: string,
	) =>
		call(app, "POST", path, {
			headers: token
				? { authorization: `Bearer ${token}` }
				: { ...(await sessionFor(userId)) },
			body,
		});

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});

	beforeEach(async () => {
		await resetTestDb();
		team = await createTeam();
		await getDb()
			.update(workspaces)
			.set({ plan: "team", aiFeatures: true })
			.where(eq(workspaces.id, team.workspace.id));
		const period = await createPeriod(
			team.workspace.id,
			"2026-10-26T00:00:00.000Z",
			"2026-11-01T23:59:59.000Z",
			"2026-11-02T17:00:00.000Z",
			"Week of 26 October",
		);
		periodId = period.id;
	});

	it("refuses a call with no token", async () => {
		const res = await post(0, "/assistant/draft", {}, "no-such-token");

		expect(res.status).toBe(401);
	});

	it("refuses a Workspace with AI switched off", async () => {
		const off = await createTeam();

		const res = await post(off.staffUser.id, "/assistant/draft", {
			workspaceId: String(off.workspace.id),
			periodId: String(periodId),
			section: "accomplishments",
			notes: "anything",
		});

		expect(res.status).toBe(403);
	});

	it("lets a Starter Workspace use AI once an Admin switches it on", async () => {
		const starter = await createTeam();
		await getDb()
			.update(workspaces)
			.set({ aiFeatures: true })
			.where(eq(workspaces.id, starter.workspace.id));

		const res = await post(starter.staffUser.id, "/assistant/draft", {
			workspaceId: String(starter.workspace.id),
			periodId: String(periodId),
			section: "accomplishments",
			notes: "anything",
		});

		expect(res.status).not.toBe(403);
	});

	it("answers 503 when no key is configured", async () => {
		const res = await post(team.staffUser.id, "/assistant/draft", {
			workspaceId: String(team.workspace.id),
			periodId: String(periodId),
			section: "accomplishments",
			notes: "closed five tickets",
		});

		expect(res.status).toBe(503);
		expect(JSON.stringify(res.data ?? res)).toContain("not configured");
	});

	it("rejects a body that names a field it does not have", async () => {
		const res = await post(team.staffUser.id, "/assistant/draft", {
			workspaceId: String(team.workspace.id),
			periodId: String(periodId),
			section: "accomplishments",
			membershipId: "9",
		});

		expect(res.status).toBe(400);
	});

	it("rejects a section it does not have", async () => {
		const res = await post(team.staffUser.id, "/assistant/draft", {
			workspaceId: String(team.workspace.id),
			periodId: String(periodId),
			section: "summary",
		});

		expect(res.status).toBe(400);
	});

	it("rejects an empty question and accepts a two letter greeting", async () => {
		const empty = await post(team.staffUser.id, "/assistant/ask", {
			workspaceId: String(team.workspace.id),
			question: "   ",
		});
		expect(empty.status).toBe(400);

		const hi = askBodySchema.safeParse({
			workspaceId: String(team.workspace.id),
			question: "hi",
		});
		expect(hi.success).toBe(true);
	});

	it("answers 404 for a Workspace the caller is not in", async () => {
		const elsewhere = await createTeam();

		const res = await post(team.staffUser.id, "/assistant/draft", {
			workspaceId: String(elsewhere.workspace.id),
			periodId: String(periodId),
			section: "accomplishments",
			notes: "anything",
		});

		expect(res.status).toBe(404);
	});
});
