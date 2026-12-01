/**
 * Search over reports (analytics-and-search): the scope by role is the whole point, so each case
 * asserts the exact rows, not just a status.
 */
import "./helpers/app";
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
import { escapeLike, snippetOf } from "@/modules/search/search.service";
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
const text = (s: string) =>
	`<p>${s} and enough other words to pass the fifty character minimum.</p>`;

describe("search", () => {
	let app: Hono;
	let team: Awaited<ReturnType<typeof createTeam>>;
	let ws: number;
	let periodId: number;
	let other: { userId: number };

	const req = async (
		userId: number,
		method: string,
		path: string,
		body?: unknown,
	) => call(app, method, path, { headers: await sessionFor(userId), body });
	const write = async (
		userId: number,
		accomplishments: string,
		submit = true,
	) => {
		const draft = await req(userId, "PATCH", "/reports/draft", {
			periodId: String(periodId),
			accomplishments,
		});
		expect(draft.status).toBe(200);
		if (submit) {
			expect(
				(await req(userId, "POST", `/reports/${draft.data.id}/submit`)).status,
			).toBe(200);
		}
		return draft.data.id as string;
	};
	const find = async (userId: number, q: string, extra = "") =>
		req(
			userId,
			"GET",
			`/workspaces/${ws}/search?q=${encodeURIComponent(q)}${extra}`,
		);
	const ids = (res: { data: { reportId: string }[] }) =>
		res.data.map((h) => h.reportId).sort();

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});
	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(NOW));
		await resetTestDb();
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
		const space = await createSpace(ws, "Field Operations");
		const user = await createUser();
		await addMember(ws, user.id, "staff", space.id);
		other = { userId: user.id };
	});
	afterEach(() => vi.useRealTimers());

	it("gives a Staff member only their own reports, never somebody else's", async () => {
		const mine = await write(
			team.staffUser.id,
			text("Closed the harbour audit"),
		);
		await write(other.userId, text("Closed the harbour inspection"));
		const res = await find(team.staffUser.id, "harbour");
		expect(res.status).toBe(200);
		expect(ids(res)).toEqual([mine]);
	});

	it("gives a Head their Space and their own, not another Space", async () => {
		const inSpace = await write(
			team.staffUser.id,
			text("Closed the harbour audit"),
		);
		await write(other.userId, text("Closed the harbour inspection"));
		const res = await find(team.headUser.id, "harbour");
		expect(ids(res)).toEqual([inSpace]);
	});

	it("gives an Admin every submitted report in the Workspace", async () => {
		const a = await write(team.staffUser.id, text("Closed the harbour audit"));
		const b = await write(other.userId, text("Closed the harbour inspection"));
		expect(ids(await find(team.admin.id, "harbour"))).toEqual([a, b].sort());
	});

	it("never returns a draft to anyone but its author", async () => {
		const draft = await write(
			team.staffUser.id,
			text("Draft about the harbour"),
			false,
		);
		expect(ids(await find(team.staffUser.id, "harbour"))).toEqual([draft]);
		expect((await find(team.headUser.id, "harbour")).data).toEqual([]);
		expect((await find(team.admin.id, "harbour")).data).toEqual([]);
	});

	it("never crosses a Workspace", async () => {
		await write(team.staffUser.id, text("Closed the harbour audit"));
		const outsider = await createTeam();
		const res = await req(
			outsider.admin.id,
			"GET",
			`/workspaces/${outsider.workspace.id}/search?q=harbour`,
		);
		expect(res.data).toEqual([]);
		const wrong = await req(
			outsider.admin.id,
			"GET",
			`/workspaces/${ws}/search?q=harbour`,
		);
		expect(wrong.status).toBe(404);
	});

	it("returns a plain-text snippet around the match with the author and period", async () => {
		await write(team.staffUser.id, text("Closed the harbour audit"));
		const res = await find(team.admin.id, "HARBOUR");
		expect(res.data[0]).toMatchObject({
			periodLabel: "Week of 26 October",
			authorName: `${team.staffUser.firstName} ${team.staffUser.lastName}`,
		});
		expect(res.data[0].snippet).toContain("harbour audit");
		expect(res.data[0].snippet).not.toContain("<p>");
	});

	it("does not match markup, only the words a person wrote", async () => {
		await write(team.staffUser.id, text("Closed the harbour audit"));
		expect((await find(team.admin.id, "strong")).data).toEqual([]);
		expect((await find(team.admin.id, "<p>")).data).toEqual([]);
	});

	it("treats percent, underscore and backslash as ordinary characters", async () => {
		await write(team.staffUser.id, text("Reached 100% of the target"));
		await write(other.userId, text("Closed the harbour audit"));
		expect((await find(team.admin.id, "100%")).data).toHaveLength(1);
		expect((await find(team.admin.id, "%%")).data).toEqual([]);
		expect((await find(team.admin.id, "__")).data).toEqual([]);
	});

	it("rejects a query that is too short or too long, and a limit out of range", async () => {
		expect((await find(team.admin.id, "a")).status).toBe(400);
		expect((await find(team.admin.id, "x".repeat(101))).status).toBe(400);
		expect((await find(team.admin.id, "harbour", "&limit=0")).status).toBe(400);
		expect((await find(team.admin.id, "harbour", "&limit=51")).status).toBe(
			400,
		);
	});

	it("honours the limit", async () => {
		await write(team.staffUser.id, text("Closed the harbour audit"));
		await write(other.userId, text("Closed the harbour inspection"));
		expect(
			(await find(team.admin.id, "harbour", "&limit=1")).data,
		).toHaveLength(1);
	});

	it("needs a signed-in member", async () => {
		const res = await call(app, "GET", `/workspaces/${ws}/search?q=harbour`);
		expect(res.status).toBe(401);
	});
});

describe("search helpers", () => {
	it("escapes the LIKE wildcards", () => {
		expect(escapeLike("50%_a\\b")).toBe("50\\%\\_a\\\\b");
	});
	it("returns null when the text does not hold the query", () => {
		expect(snippetOf("nothing here", "harbour")).toBeNull();
	});
	it("cuts a long text to a window with ellipses", () => {
		const long = `${"a ".repeat(100)}harbour${" b".repeat(100)}`;
		const s = snippetOf(long, "harbour") ?? "";
		expect(s.startsWith("...")).toBe(true);
		expect(s.endsWith("...")).toBe(true);
		expect(s).toContain("harbour");
		expect(s.length).toBeLessThan(200);
	});
});
