/**
 * Exports (export-reports, export-audit-file): Admin only, one active at a time and five a day,
 * the audit file on the Enterprise plan, files that are safe to open in a spreadsheet.
 * The queue and the bucket are replaced; the database and Redis are real.
 */
import "./helpers/app";
import { sql } from "drizzle-orm";
import type { Hono } from "hono";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { getDb } from "@/db/postgres.db";
import { csvCell, neutralise, toCsv } from "@/modules/export/export.csv";
import { ExportService } from "@/modules/export/export.service";
import { CacheService } from "@/services/cache.service";
import { ExportQueueService } from "@/services/queues/export.queue.service";
import { StorageService } from "@/services/storage.service";
import { buildApp, call } from "./helpers/app";
import { sessionFor } from "./helpers/auth";
import { resetTestDb, setupTestDb } from "./helpers/db";
import { createPeriod, createTeam, createUser } from "./helpers/factories";

const NOW = "2026-10-28T11:00:00.000Z";
const RANGE = { format: "csv", from: "2026-10-01", to: "2026-10-31" };

describe("csv cells", () => {
	it("neutralises anything a spreadsheet would run as a formula", () => {
		for (const v of ['=HYPERLINK("http://x","y")', "+1+1", "-2", "@SUM(A1)"]) {
			expect(neutralise(v)).toBe(`'${v}`);
		}
		expect(neutralise("plain")).toBe("plain");
	});
	it("keeps a comma, a quote and a line break inside one cell", () => {
		const csv = toCsv(["a", "b"], [['he said "hi", then\nleft', "x"]]);
		expect(csv).toBe('a,b\r\n"he said ""hi"", then\nleft",x');
		expect(csvCell(null)).toBe("");
	});
});

describe("exports", () => {
	let app: Hono;
	let team: Awaited<ReturnType<typeof createTeam>>;
	let ws: number;
	const uploads: { key: string; body: string }[] = [];
	const queued: string[] = [];
	const cache = CacheService.getInstance();

	const req = async (
		userId: number,
		method: string,
		path: string,
		body?: unknown,
	) => call(app, method, path, { headers: await sessionFor(userId), body });
	const ask = (userId: number, body: Record<string, unknown> = RANGE) =>
		req(userId, "POST", `/workspaces/${ws}/exports`, body);

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
		(ExportQueueService as unknown as { instance: unknown }).instance = {
			add: async (_n: string, data: { exportId: string }) => {
				queued.push(data.exportId);
			},
		};
		const storage = StorageService.getInstance();
		vi.spyOn(storage, "upload").mockImplementation((async (a: {
			key: string;
			body: Buffer;
		}) => {
			uploads.push({ key: a.key, body: a.body.toString("utf8") });
			return { key: a.key };
		}) as never);
		vi.spyOn(storage, "generatePresignedDownloadUrl").mockImplementation(
			(async (a: { key: string }) =>
				`https://files.example.com/${a.key}?sig=1`) as never,
		);
		vi.spyOn(storage, "delete").mockResolvedValue(undefined as never);
	});
	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(NOW));
		await resetTestDb();
		team = await createTeam();
		ws = team.workspace.id;
		uploads.length = 0;
		queued.length = 0;
		for (const id of [1, 2, 3]) {
			await cache.delete(`export:active:${id}`);
			await cache.delete(`export:count:${id}:20261028`);
		}
	});
	afterEach(() => vi.useRealTimers());

	it("accepts an Admin's request and queues one job", async () => {
		const res = await ask(team.admin.id);
		expect(res.status).toBe(202);
		expect(res.data).toMatchObject({
			status: "queued",
			format: "csv",
			kind: "reports",
		});
		expect(queued).toEqual([res.data.id]);
	});

	it("refuses a Head, a Staff member, and answers 404 for a stranger", async () => {
		expect((await ask(team.headUser.id)).status).toBe(403);
		expect((await ask(team.staffUser.id)).status).toBe(403);
		const stranger = await createUser();
		expect((await ask(stranger.id)).status).toBe(404);
		expect(
			(await call(app, "POST", `/workspaces/${ws}/exports`, { body: RANGE }))
				.status,
		).toBe(401);
		expect(queued).toEqual([]);
	});

	it("rejects a bad range or format with 400", async () => {
		expect(
			(
				await ask(team.admin.id, {
					...RANGE,
					from: "2026-11-01",
					to: "2026-10-01",
				})
			).status,
		).toBe(400);
		expect(
			(await ask(team.admin.id, { ...RANGE, format: "xlsx" })).status,
		).toBe(400);
		expect((await ask(team.admin.id, { ...RANGE, from: "soon" })).status).toBe(
			400,
		);
	});

	it("allows one active export, then 409, and frees the lock when the build ends", async () => {
		const first = await ask(team.admin.id);
		expect((await ask(team.admin.id)).status).toBe(409);
		await ExportService.getInstance().run(first.data.id);
		expect((await ask(team.admin.id)).status).toBe(202);
	});

	it("allows five a day and the sixth is 429", async () => {
		for (let i = 0; i < 5; i++) {
			const r = await ask(team.admin.id);
			expect(r.status).toBe(202);
			await ExportService.getInstance().run(r.data.id);
		}
		const sixth = await ask(team.admin.id);
		expect(sixth.status).toBe(429);
		expect(queued).toHaveLength(5);
		// the refused request must not leave the Workspace locked
		await cache.delete(`export:count:${ws}:20261028`);
		expect((await ask(team.admin.id)).status).toBe(202);
	});

	describe("the file", () => {
		beforeEach(async () => {
			const period = await createPeriod(
				ws,
				"2026-10-26T00:00:00.000Z",
				"2026-11-01T23:59:59.000Z",
				"2026-11-02T17:00:00.000Z",
				"Week of 26 October",
			);
			const draft = await req(team.staffUser.id, "PATCH", "/reports/draft", {
				periodId: String(period.id),
				accomplishments: `<p>=HYPERLINK("http://x","y") and a, comma plus "quotes" for the team this week.</p>`,
			});
			await req(team.staffUser.id, "POST", `/reports/${draft.data.id}/submit`);
		});

		it("builds the CSV with the rows, neutralised, and downloads through a short link", async () => {
			const asked = await ask(team.admin.id);
			await ExportService.getInstance().run(asked.data.id);
			const status = await req(
				team.admin.id,
				"GET",
				`/workspaces/${ws}/exports/${asked.data.id}`,
			);
			expect(status.data).toMatchObject({ status: "ready", rows: 1 });
			expect(status.data).not.toHaveProperty("key");
			const file = uploads[0]?.body ?? "";
			expect(file.split("\r\n")[0]).toContain("Accomplishments");
			expect(file).toContain(
				`"'=HYPERLINK(""http://x"",""y"") and a, comma plus ""quotes"" for the team this week."`,
			);
			expect(file).toContain("Week of 26 October");
			const link = await req(
				team.admin.id,
				"GET",
				`/workspaces/${ws}/exports/${asked.data.id}/download`,
			);
			expect(link.status).toBe(200);
			expect(link.data.url).toContain(`exports/${ws}/${asked.data.id}.csv`);
			const audit = await getDb().execute(
				sql`select action from audit_logs order by id`,
			);
			const actions = (audit.rows as { action: string }[]).map((r) => r.action);
			expect(actions).toEqual(
				expect.arrayContaining(["export.requested", "export.downloaded"]),
			);
		});

		it("leaves out drafts and reports outside the range", async () => {
			const asked = await ask(team.admin.id, {
				...RANGE,
				from: "2026-01-01",
				to: "2026-01-31",
			});
			await ExportService.getInstance().run(asked.data.id);
			const status = await req(
				team.admin.id,
				"GET",
				`/workspaces/${ws}/exports/${asked.data.id}`,
			);
			expect(status.data.rows).toBe(0);
		});

		it("answers 409 before ready and 404 for another Workspace's export", async () => {
			const asked = await ask(team.admin.id);
			const early = await req(
				team.admin.id,
				"GET",
				`/workspaces/${ws}/exports/${asked.data.id}/download`,
			);
			expect(early.status).toBe(409);
			const other = await createTeam();
			const wrong = await req(
				other.admin.id,
				"GET",
				`/workspaces/${other.workspace.id}/exports/${asked.data.id}`,
			);
			expect(wrong.status).toBe(404);
		});

		it("ends as failed with a short message when the build breaks, and frees the lock", async () => {
			const asked = await ask(team.admin.id);
			vi.spyOn(StorageService.getInstance(), "upload").mockRejectedValueOnce(
				new Error("bucket down"),
			);
			await ExportService.getInstance().run(asked.data.id);
			const status = await req(
				team.admin.id,
				"GET",
				`/workspaces/${ws}/exports/${asked.data.id}`,
			);
			expect(status.data).toMatchObject({
				status: "failed",
				message: "The export could not be built. Try again.",
			});
			expect((await ask(team.admin.id)).status).toBe(202);
		});
	});

	describe("the audit file", () => {
		it("is refused below Enterprise, with the plan in the message", async () => {
			const res = await ask(team.admin.id, { ...RANGE, kind: "audit" });
			expect(res.status).toBe(403);
			expect(res.json?.error?.code).toBe("AUDIT_PLAN");
			expect(queued).toEqual([]);
		});

		it("is built on Enterprise with time, person, action and summary only", async () => {
			await getDb().execute(
				sql`update workspaces set plan = 'enterprise' where id = ${ws}`,
			);
			await req(team.admin.id, "POST", `/workspaces/${ws}/spaces`, {
				name: "Finance",
			});
			const asked = await ask(team.admin.id, {
				...RANGE,
				kind: "audit",
				from: "2020-01-01",
				to: "2099-12-31",
			});
			expect(asked.status).toBe(202);
			await ExportService.getInstance().run(asked.data.id);
			const file = uploads[0]?.body ?? "";
			expect(file.split("\r\n")[0]).toBe("Time,Person,Action,Summary");
			expect(file).toContain("space.created");
			expect(file).not.toMatch(/token|password|otp/i);
		});
	});
});
