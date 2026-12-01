/**
 * The review list over HTTP (reports-live D3, D4).
 *
 * The only thing that matters here is the scope: an Admin sees the Workspace, a Head sees their
 * own Space, Staff see nothing, and a stranger gets the same 404 as a Workspace that does not
 * exist. Each case asserts the rows as well as the status, so a list that leaks one row fails.
 */
import "./helpers/auth";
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
import { buildApp, call } from "./helpers/app";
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

describe("workspace reports", () => {
	let app: Hono;
	let team: Awaited<ReturnType<typeof createTeam>>;
	let ws: number;
	let periodId: number;
	/** A Staff member in a second Space, so "the Head's own Space" is not "the Workspace". */
	let otherSpace: {
		id: number;
		staffUserId: number;
		staffMembershipId: number;
	};

	const req = async (
		userId: number,
		method: string,
		path: string,
		body?: unknown,
	) => call(app, method, path, { headers: await sessionFor(userId), body });

	const submitted = async (userId: number) => {
		const draft = await req(userId, "PATCH", "/reports/draft", {
			periodId: String(periodId),
			accomplishments: LONG,
		});
		expect(draft.status).toBe(200);
		const res = await req(userId, "POST", `/reports/${draft.data.id}/submit`);
		expect(res.status).toBe(200);
		return draft.data.id as string;
	};

	const reviewPath = (id = ws) => `/workspaces/${id}/reports`;

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});

	beforeEach(async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(NOW));
		await resetTestDb();
		team = await createTeam();
		ws = team.workspace.id;
		const period = await createPeriod(
			ws,
			"2026-10-26T00:00:00.000Z",
			"2026-11-01T23:59:59.000Z",
			"2026-11-02T17:00:00.000Z",
			"Week of 26 October",
		);
		periodId = period.id;

		const space = await createSpace(ws, "Field Operations");
		const user = await createUser();
		const membership = await addMember(ws, user.id, "staff", space.id);
		otherSpace = {
			id: space.id,
			staffUserId: user.id,
			staffMembershipId: membership.id,
		};
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	/* @info - review-access-parity D1: the Admin list is what the Admin can open, so a Space that has a Head keeps its Staff reports with that Head. */
	it("gives an Admin the reports no Head reviews: a headless Space, or a Head author", async () => {
		await submitted(team.staffUser.id);
		await submitted(otherSpace.staffUserId);
		await submitted(team.headUser.id);

		const res = await req(team.admin.id, "GET", reviewPath());

		expect(res.status).toBe(200);
		expect(res.data.map((row: { space: string }) => row.space).sort()).toEqual([
			"Field Operations",
			"Platform",
		]);
		expect(
			res.data.map(
				(row: { authorMembershipId: string }) => row.authorMembershipId,
			),
		).not.toContain(String(team.staffM.id));
		expect(res.data[0]).toMatchObject({
			periodLabel: "Week of 26 October",
			submissionStatus: "submitted",
			reviewStatus: "pending",
		});
	});

	it("gives a Head only the reports from their own Space", async () => {
		await submitted(team.staffUser.id);
		await submitted(otherSpace.staffUserId);

		const res = await req(team.headUser.id, "GET", reviewPath());

		expect(res.status).toBe(200);
		expect(res.data).toHaveLength(1);
		expect(res.data[0]).toMatchObject({
			authorMembershipId: String(team.staffM.id),
			space: "Platform",
		});
	});

	/* @info - review-access-parity AC1, AC2: whatever the list shows the caller, the caller can open. */
	it("lets every caller open each report their own review list shows", async () => {
		await submitted(team.staffUser.id);
		await submitted(otherSpace.staffUserId);

		for (const userId of [team.admin.id, team.headUser.id]) {
			const list = await req(userId, "GET", reviewPath());
			expect(list.data.length).toBeGreaterThan(0);
			for (const row of list.data as { id: string }[]) {
				const read = await req(userId, "GET", `/reports/${row.id}`);
				expect(read.status, `user ${userId} report ${row.id}`).toBe(200);
			}
		}
	});

	it("still hides another Space's report from a Head", async () => {
		const other = await submitted(otherSpace.staffUserId);
		const read = await req(team.headUser.id, "GET", `/reports/${other}`);
		expect(read.status).toBe(404);
	});

	it("gives Staff an empty list, not somebody else's work", async () => {
		await submitted(team.staffUser.id);
		await submitted(otherSpace.staffUserId);

		const res = await req(team.staffUser.id, "GET", reviewPath());

		expect(res.status).toBe(200);
		expect(res.data).toEqual([]);
	});

	it("answers 404 to a caller from another Workspace", async () => {
		const elsewhere = await createTeam();

		const res = await req(elsewhere.admin.id, "GET", reviewPath());

		expect(res.status).toBe(404);
	});

	it("keeps a draft out of the review list", async () => {
		await req(team.staffUser.id, "PATCH", "/reports/draft", {
			periodId: String(periodId),
			accomplishments: LONG,
		});

		const res = await req(team.admin.id, "GET", reviewPath());

		expect(res.status).toBe(200);
		expect(res.data).toEqual([]);
	});

	it("filters by review status", async () => {
		const id = await submitted(otherSpace.staffUserId);

		const approved = await req(
			team.admin.id,
			"GET",
			`${reviewPath()}?status=approved`,
		);
		const pending = await req(
			team.admin.id,
			"GET",
			`${reviewPath()}?status=pending`,
		);

		expect(approved.data).toEqual([]);
		expect(pending.data.map((row: { id: string }) => row.id)).toEqual([id]);
	});

	it("rejects a status the list does not have", async () => {
		const res = await req(team.admin.id, "GET", `${reviewPath()}?status=draft`);

		expect(res.status).toBe(400);
	});
});
