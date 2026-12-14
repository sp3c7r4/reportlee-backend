/** Report attachments: signed upload, ownership of the key, signed download. */
import "./helpers/auth";
import { sql } from "drizzle-orm";
import type { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/postgres.db";
import { StorageService } from "@/services/storage.service";
import { buildApp, call } from "./helpers/app";
import { sessionFor } from "./helpers/auth";
import { resetTestDb, setupTestDb } from "./helpers/db";
import {
	addMember,
	createPeriod,
	createTeam,
	createUser,
} from "./helpers/factories";

const NOW = "2026-10-28T11:00:00.000Z";
const LONG = `<p>${"Met every partner on the list and closed five tickets."}</p>`;

describe("report attachments", () => {
	let app: Hono;
	let team: Awaited<ReturnType<typeof createTeam>>;
	let periodId: number;
	const req = async (
		userId: number,
		method: string,
		path: string,
		body?: unknown,
	) => call(app, method, path, { headers: await sessionFor(userId), body });
	const presign = (userId: number, body: Record<string, unknown>) =>
		req(userId, "POST", "/reports/attachments/presign", body);

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});
	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(NOW));
		await resetTestDb();
		team = await createTeam();
		await getDb().execute(
			sql.raw(
				`update workspaces set time_zone = 'Africa/Lagos', created_at = '2026-10-01T00:00:00Z' where id = ${team.workspace.id}`,
			),
		);
		periodId = (
			await createPeriod(
				team.workspace.id,
				"2026-10-25T23:00:00.000Z",
				"2026-11-01T22:59:59.000Z",
				"2026-11-02T16:00:00.000Z",
				"Week of 26 October",
			)
		).id;
		const storage = StorageService.getInstance();
		vi.spyOn(storage, "generatePresignedUploadUrl").mockImplementation(
			(async (a: { key: string }) => ({
				url: "https://bucket.test/put",
				key: a.key,
				bucket: "b",
			})) as never,
		);
		vi.spyOn(storage, "generatePresignedDownloadUrl").mockResolvedValue(
			"https://bucket.test/get",
		);
	});

	it("signs an upload under the caller's own folder", async () => {
		const res = await presign(team.staffUser.id, {
			filename: "a.pdf",
			contentType: "application/pdf",
			size: 10,
		});
		expect(res.status).toBe(201);
		expect(res.data.key).toContain(
			`reportlee/report-files/${team.staffUser.id}/`,
		);
		expect(res.data.uploadUrl).toBe("https://bucket.test/put");
	});

	it("refuses a bad type and a big file", async () => {
		expect(
			(
				await presign(team.staffUser.id, {
					filename: "a.exe",
					contentType: "x/y",
					size: 1,
				})
			).status,
		).toBe(400);
		expect(
			(
				await presign(team.staffUser.id, {
					filename: "a.pdf",
					contentType: "application/pdf",
					size: 20_000_000,
				})
			).status,
		).toBe(400);
	});

	it("refuses a key from another person's folder", async () => {
		const res = await req(team.staffUser.id, "PATCH", "/reports/draft", {
			periodId: String(periodId),
			attachments: [
				{
					name: "a.pdf",
					size: 1,
					type: "application/pdf",
					key: "reportlee/report-files/999999/x.pdf",
				},
			],
		});
		expect(res.status).toBe(400);
	});

	it("stores the key, marks it uploaded, and signs a download only for a key on the report", async () => {
		const key = (
			await presign(team.staffUser.id, {
				filename: "a.pdf",
				contentType: "application/pdf",
				size: 10,
			})
		).data.key;
		const saved = await req(team.staffUser.id, "PATCH", "/reports/draft", {
			periodId: String(periodId),
			accomplishments: LONG,
			attachments: [{ name: "a.pdf", size: 10, type: "application/pdf", key }],
		});
		expect(saved.status).toBe(200);
		expect(saved.data.attachments[0]).toMatchObject({ key, uploaded: true });
		const done = await req(
			team.staffUser.id,
			"POST",
			`/reports/${saved.data.id}/submit`,
		);
		expect(done.status).toBe(200);
		const ok = await req(
			team.staffUser.id,
			"GET",
			`/reports/${saved.data.id}/attachments/download?key=${encodeURIComponent(key)}`,
		);
		expect(ok.status).toBe(200);
		expect(ok.data.url).toBe("https://bucket.test/get");
		const other = await req(
			team.staffUser.id,
			"GET",
			`/reports/${saved.data.id}/attachments/download?key=${encodeURIComponent("reportlee/report-files/1/z.pdf")}`,
		);
		expect(other.status).toBe(404);
		const stranger = await createUser();
		const denied = await req(
			stranger.id,
			"GET",
			`/reports/${saved.data.id}/attachments/download?key=${encodeURIComponent(key)}`,
		);
		expect([403, 404]).toContain(denied.status);
	});
});
