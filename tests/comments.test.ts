/**
 * Comments on a report (comments-and-tasks-backend): who may read and write a thread, that the
 * server stores what it shows, and that a body is plain text.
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
import { buildApp, call, resetQueue } from "./helpers/app";
import { sessionFor } from "./helpers/auth";
import { resetTestDb, setupTestDb } from "./helpers/db";
import {
	addMember,
	createPeriod,
	createTeam,
	createUser,
} from "./helpers/factories";

const NOW = "2026-10-28T11:00:00.000Z";
const LONG = "<p>Met every partner on the list and closed five tickets.</p>";

describe("report comments", () => {
	let app: Hono;
	let team: Awaited<ReturnType<typeof createTeam>>;
	let ws: number;
	let periodId: number;
	let reportId: string;

	const req = async (
		userId: number,
		method: string,
		path: string,
		body?: unknown,
	) => call(app, method, path, { headers: await sessionFor(userId), body });
	const post = (userId: number, body: unknown, id = reportId) =>
		req(userId, "POST", `/reports/${id}/comments`, { body });
	const list = (userId: number, id = reportId) =>
		req(userId, "GET", `/reports/${id}/comments`);
	const inbox = async (userId: number) =>
		(await req(userId, "GET", "/notifications")).data.items as {
			metadata: { kind: string };
		}[];

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});
	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(NOW));
		await resetTestDb();
		resetQueue();
		team = await createTeam();
		ws = team.workspace.id;
		periodId = (
			await createPeriod(
				ws,
				"2026-10-26T00:00:00.000Z",
				"2026-11-01T23:59:59.000Z",
				"2026-11-02T17:00:00.000Z",
				"Week of 26 October",
			)
		).id;
		const draft = await req(team.staffUser.id, "PATCH", "/reports/draft", {
			periodId: String(periodId),
			accomplishments: LONG,
		});
		reportId = draft.data.id;
		await req(team.staffUser.id, "POST", `/reports/${reportId}/submit`);
	});
	afterEach(() => vi.useRealTimers());

	it("lets the Head start a thread and the author reply, newest last, with names", async () => {
		const first = await post(team.headUser.id, "Please add the figures.");
		expect(first.status).toBe(201);
		expect(first.data).toMatchObject({
			body: "Please add the figures.",
			authorMembershipId: String(team.headM.id),
			authorName: `${team.headUser.firstName} ${team.headUser.lastName}`,
		});
		const reply = await post(team.staffUser.id, "Added them.");
		expect(reply.status).toBe(201);

		const read = await list(team.staffUser.id);
		expect(read.status).toBe(200);
		expect(read.data.map((c: { body: string }) => c.body)).toEqual([
			"Please add the figures.",
			"Added them.",
		]);
	});

	it("does not let the author start a thread", async () => {
		const res = await post(team.staffUser.id, "Hello?");
		expect(res.status).toBe(403);
		expect(res.error?.code ?? res.json?.error?.code).toBe("REVIEWER_STARTS");
		expect((await list(team.headUser.id)).data).toEqual([]);
	});

	it("lets an Admin read the thread but not write in it", async () => {
		await post(team.headUser.id, "Looks fine.");
		expect((await list(team.admin.id)).status).toBe(200);
		const res = await post(team.admin.id, "Admin note");
		expect(res.status).toBe(403);
		expect(res.json?.error?.code).toBe("NOT_PARTICIPANT");
	});

	it("gives a colleague who is not part of the report, and a stranger, the same 404", async () => {
		const colleague = await createUser();
		await addMember(ws, colleague.id, "staff", team.space.id);
		const stranger = await createUser();
		for (const userId of [colleague.id, stranger.id]) {
			expect((await list(userId)).status).toBe(404);
			expect((await post(userId, "hi")).status).toBe(404);
		}
	});

	it("gives 404 for a report that does not exist and for a draft", async () => {
		expect((await list(team.headUser.id, "99999")).status).toBe(404);
		const other = await createUser();
		const m = await addMember(ws, other.id, "staff", team.space.id);
		expect(m.id).toBeGreaterThan(0);
		const draft = await req(other.id, "PATCH", "/reports/draft", {
			periodId: String(periodId),
			accomplishments: LONG,
		});
		expect((await post(team.headUser.id, "x", draft.data.id)).status).toBe(404);
	});

	it("refuses an empty body, a body of spaces and a body over 2000 characters", async () => {
		for (const body of ["", "   ", "x".repeat(2001)]) {
			expect((await post(team.headUser.id, body)).status).toBe(400);
		}
		expect((await list(team.headUser.id)).data).toEqual([]);
	});

	it("keeps markup as plain text, exactly as typed", async () => {
		const res = await post(team.headUser.id, "<img src=x onerror=alert(1)>");
		expect(res.status).toBe(201);
		expect(res.data.body).toBe("<img src=x onerror=alert(1)>");
	});

	it("refuses to write when the Workspace is read-only", async () => {
		await getDb().execute(
			sql.raw(`update workspaces set read_only = true where id = ${ws}`),
		);
		const res = await post(team.headUser.id, "note");
		expect(res.status).toBe(403);
		expect(res.json?.error?.code).toBe("WORKSPACE_READ_ONLY");
	});

	it("tells the other side: the author when a reviewer comments, the Head when the author replies", async () => {
		await post(team.headUser.id, "One question.");
		expect(
			(await inbox(team.staffUser.id)).map((n) => n.metadata.kind),
		).toContain("comment.posted");
		await post(team.staffUser.id, "Answered.");
		const head = (await inbox(team.headUser.id)).map((n) => n.metadata.kind);
		expect(head.filter((k) => k === "comment.posted")).toHaveLength(1);
	});
});
