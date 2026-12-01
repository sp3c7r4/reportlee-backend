/**
 * review-decisions: who may decide on a report, what a decision writes, and what it never allows.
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
	createSpace,
	createTeam,
	createUser,
} from "./helpers/factories";

const NOW = "2026-10-28T11:00:00.000Z";
const LONG = "<p>Met every partner on the list and closed five tickets.</p>";

describe("review decisions", () => {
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
	const decide = (userId: number, body: unknown, id = reportId) =>
		req(userId, "POST", `/reports/${id}/review`, body);
	const submit = async (userId: number) => {
		const draft = await req(userId, "PATCH", "/reports/draft", {
			periodId: String(periodId),
			accomplishments: LONG,
		});
		const res = await req(userId, "POST", `/reports/${draft.data.id}/submit`);
		expect(res.status).toBe(200);
		return draft.data.id as string;
	};
	const q = async (text: string) =>
		(await getDb().execute(sql.raw(text))).rows as Record<string, unknown>[];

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
		reportId = await submit(team.staffUser.id);
	});
	afterEach(() => vi.useRealTimers());

	it("lets the Head approve: status, event, audit row, and the author is told", async () => {
		const res = await decide(team.headUser.id, { decision: "approved" });
		expect(res.status).toBe(200);
		expect(res.data).toMatchObject({ reviewStatus: "approved" });
		const events = await q(
			`select kind from report_events where report_id = ${reportId} order by id`,
		);
		expect(events.map((e) => e.kind)).toEqual([
			"submitted",
			"seen",
			"approved",
		]);
		const audit = await q(
			`select action from audit_logs where action = 'report.decided'`,
		);
		expect(audit).toHaveLength(1);
		const inbox = (await req(team.staffUser.id, "GET", "/notifications")).data
			.items as { title: string; metadata: { kind: string } }[];
		expect(inbox.map((n) => n.metadata.kind)).toContain("report.decided");
	});

	it("stores the reason of a change request as a comment the author can read", async () => {
		const res = await decide(team.headUser.id, {
			decision: "changes_requested",
			comment: "  Add the numbers.  ",
		});
		expect(res.status).toBe(200);
		expect(res.data.reviewStatus).toBe("rejected");
		const thread = await req(
			team.staffUser.id,
			"GET",
			`/reports/${reportId}/comments`,
		);
		expect(thread.data.map((c: { body: string }) => c.body)).toEqual([
			"Add the numbers.",
		]);
	});

	it("needs a reason to request changes, keyed by the comment field", async () => {
		for (const comment of [undefined, "", "   "]) {
			const res = await decide(team.headUser.id, {
				decision: "changes_requested",
				comment,
			});
			expect(res.status).toBe(400);
			expect(Object.keys(res.error ?? {})).toContain("comment");
		}
		expect(
			(await req(team.staffUser.id, "GET", `/reports/${reportId}`)).data
				.reviewStatus,
		).toBe("pending");
	});

	it("refuses an unknown decision", async () => {
		expect((await decide(team.headUser.id, { decision: "maybe" })).status).toBe(
			400,
		);
	});

	it("answers a second decision with 409 and changes nothing", async () => {
		await decide(team.headUser.id, { decision: "approved" });
		const again = await decide(team.headUser.id, {
			decision: "changes_requested",
			comment: "Actually no.",
		});
		expect(again.status).toBe(409);
		expect(again.json?.error?.code).toBe("ALREADY_DECIDED");
		expect(
			(await req(team.staffUser.id, "GET", `/reports/${reportId}`)).data
				.reviewStatus,
		).toBe("approved");
	});

	it("does not let the author decide on their own report", async () => {
		const res = await decide(team.staffUser.id, { decision: "approved" });
		expect(res.status).toBe(403);
		expect(res.json?.error?.code).toBe("CANNOT_REVIEW_OWN");
	});

	it("gives a colleague and a stranger 404, and a Head of another Space 404", async () => {
		const colleague = await createUser();
		await addMember(ws, colleague.id, "staff", team.space.id);
		const stranger = await createUser();
		const otherSpace = await createSpace(ws, "Field Operations");
		const otherHead = await createUser();
		await addMember(ws, otherHead.id, "head", otherSpace.id);
		for (const userId of [colleague.id, stranger.id, otherHead.id]) {
			expect((await decide(userId, { decision: "approved" })).status).toBe(404);
		}
	});

	it("lets an Admin read but not decide where a Head reviews, and decide where nobody does", async () => {
		const refused = await decide(team.admin.id, { decision: "approved" });
		expect(refused.status).toBe(403);
		expect(refused.json?.error?.code).toBe("NOT_REVIEWER");

		const space = await createSpace(ws, "Field Operations");
		const user = await createUser();
		await addMember(ws, user.id, "staff", space.id);
		const headless = await submit(user.id);
		const ok = await decide(team.admin.id, { decision: "approved" }, headless);
		expect(ok.status).toBe(200);
	});

	it("lets an Admin decide on a report a Head wrote, and not the Head on their own", async () => {
		const headReport = await submit(team.headUser.id);
		expect(
			(await decide(team.headUser.id, { decision: "approved" }, headReport))
				.status,
		).toBe(403);
		expect(
			(await decide(team.admin.id, { decision: "approved" }, headReport))
				.status,
		).toBe(200);
	});

	it("gives 404 for a draft and for a report that does not exist", async () => {
		const other = await createUser();
		await addMember(ws, other.id, "staff", team.space.id);
		const draft = await req(other.id, "PATCH", "/reports/draft", {
			periodId: String(periodId),
			accomplishments: LONG,
		});
		expect(
			(await decide(team.headUser.id, { decision: "approved" }, draft.data.id))
				.status,
		).toBe(404);
		expect(
			(await decide(team.headUser.id, { decision: "approved" }, "99999"))
				.status,
		).toBe(404);
	});

	it("refuses to decide in a read-only Workspace", async () => {
		await q(`update workspaces set read_only = true where id = ${ws}`);
		const res = await decide(team.headUser.id, { decision: "approved" });
		expect(res.status).toBe(403);
		expect(res.json?.error?.code).toBe("WORKSPACE_READ_ONLY");
	});

	it("sends a change request back to pending when the author edits", async () => {
		await decide(team.headUser.id, {
			decision: "changes_requested",
			comment: "Add the numbers.",
		});
		const edit = await req(team.staffUser.id, "PATCH", `/reports/${reportId}`, {
			plans: "<p>Next week: finish the audit.</p>",
		});
		expect(edit.status).toBe(200);
		expect(edit.data.reviewStatus).toBe("pending");
	});

	it("does not let an approved report be edited", async () => {
		await decide(team.headUser.id, { decision: "approved" });
		const edit = await req(team.staffUser.id, "PATCH", `/reports/${reportId}`, {
			plans: "<p>Late change.</p>",
		});
		expect(edit.status).toBe(403);
	});
});
