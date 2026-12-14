/**
 * Tasks (tasks-create-and-assign): who may create one, in which mode, who sees which view, who
 * moves and deletes it. The server decides every one of these, whatever the pickers showed.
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
const LONG =
	"<p>Met every partner on the list and closed five tickets this week.</p>";

describe("tasks", () => {
	let app: Hono;
	let team: Awaited<ReturnType<typeof createTeam>>;
	let ws: number;
	let other: { user: { id: number }; m: { id: number } };

	const req = async (
		userId: number,
		method: string,
		path: string,
		body?: unknown,
	) => call(app, method, path, { headers: await sessionFor(userId), body });
	const create = (userId: number, body: Record<string, unknown>) =>
		req(userId, "POST", "/tasks", {
			workspaceId: String(ws),
			title: "Send the figures",
			dueAt: "2026-11-05",
			priority: "high",
			...body,
		});
	const list = (userId: number, view: string) =>
		req(userId, "GET", `/tasks?workspaceId=${ws}&view=${view}`);
	const inbox = async (userId: number) =>
		(await req(userId, "GET", "/notifications")).data.items as {
			metadata: { kind: string };
		}[];
	const id = (n: number) => String(n);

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
		const u = await createUser();
		other = { user: u, m: await addMember(ws, u.id, "staff", team.space.id) };
	});
	afterEach(() => vi.useRealTimers());

	it("creates a self assigned task with the caller on both sides and no report", async () => {
		const res = await create(team.staffUser.id, { mode: "self" });
		expect(res.status).toBe(201);
		expect(res.data).toMatchObject({
			reportId: null,
			status: "todo",
			assigneeMembershipId: id(team.staffM.id),
			assignedByMembershipId: id(team.staffM.id),
			dueAt: "2026-11-05",
		});
	});

	it("ignores ids sent with a self task", async () => {
		const res = await create(team.staffUser.id, {
			mode: "self",
			assigneeMembershipId: id(team.headM.id),
			assignedByMembershipId: id(team.headM.id),
		});
		expect(res.data.assigneeMembershipId).toBe(id(team.staffM.id));
	});

	it("lets a Member assign someone, and tells that person", async () => {
		const res = await create(team.staffUser.id, {
			mode: "assigned",
			assignedByMembershipId: id(team.staffM.id),
			assigneeMembershipId: id(other.m.id),
		});
		expect(res.status).toBe(201);
		expect(
			(await inbox(other.user.id)).some(
				(n) => n.metadata.kind === "task.assigned",
			),
		).toBe(true);
	});

	it("lets a Member record a task someone assigned to them, and tells the assigner", async () => {
		const res = await create(team.staffUser.id, {
			mode: "assigned",
			assignedByMembershipId: id(team.headM.id),
			assigneeMembershipId: id(team.staffM.id),
		});
		expect(res.status).toBe(201);
		expect(
			(await inbox(team.headUser.id)).some(
				(n) => n.metadata.kind === "task.assigned",
			),
		).toBe(true);
	});

	it("refuses a task between two other people, with 403", async () => {
		const res = await create(team.staffUser.id, {
			mode: "assigned",
			assignedByMembershipId: id(team.headM.id),
			assigneeMembershipId: id(other.m.id),
		});
		expect(res.status).toBe(403);
		expect(res.json?.error?.code).toBe("NOT_A_PARTY");
	});

	it("rejects the same person on both sides, a missing person and an outsider with 400", async () => {
		const same = await create(team.staffUser.id, {
			mode: "assigned",
			assignedByMembershipId: id(team.staffM.id),
			assigneeMembershipId: id(team.staffM.id),
		});
		expect(same.status).toBe(400);
		const missing = await create(team.staffUser.id, {
			mode: "assigned",
			assignedByMembershipId: id(team.staffM.id),
		});
		expect(missing.status).toBe(400);
		const stranger = await createUser();
		const outsideWs = await createTeam();
		const outsider = await addMember(
			outsideWs.workspace.id,
			stranger.id,
			"staff",
			outsideWs.space.id,
		);
		const out = await create(team.staffUser.id, {
			mode: "assigned",
			assignedByMembershipId: id(team.staffM.id),
			assigneeMembershipId: id(outsider.id),
		});
		expect(out.status).toBe(400);
	});

	it("rejects an inactive Member, an empty title and a bad date with 400", async () => {
		const gone = await createUser();
		const goneM = await addMember(ws, gone.id, "staff", team.space.id, false);
		const inactive = await create(team.staffUser.id, {
			mode: "assigned",
			assignedByMembershipId: id(team.staffM.id),
			assigneeMembershipId: id(goneM.id),
		});
		expect(inactive.status).toBe(400);
		expect(
			(await create(team.staffUser.id, { mode: "self", title: "  " })).status,
		).toBe(400);
		expect(
			(await create(team.staffUser.id, { mode: "self", dueAt: "soon" })).status,
		).toBe(400);
	});

	it("answers 401 with no token and 404 for a stranger to the Workspace", async () => {
		expect(
			(await call(app, "GET", `/tasks?workspaceId=${ws}&view=mine`)).status,
		).toBe(401);
		const stranger = await createUser();
		expect((await create(stranger.id, { mode: "self" })).status).toBe(404);
	});

	describe("views", () => {
		beforeEach(async () => {
			await create(team.staffUser.id, { mode: "self", title: "Staff own" });
			await create(other.user.id, { mode: "self", title: "Other own" });
		});
		const titles = (r: { data: { title: string }[] }) =>
			r.data.map((t) => t.title).sort();

		it("shows Staff only their own, and refuses the Everyone view", async () => {
			expect(titles(await list(team.staffUser.id, "mine"))).toEqual([
				"Staff own",
			]);
			const all = await list(team.staffUser.id, "all");
			expect(all.status).toBe(403);
			expect(all.json?.error?.code).toBe("VIEW_NOT_ALLOWED");
		});

		it("shows a Head the tasks of their Space, and an Admin everything", async () => {
			expect(titles(await list(team.headUser.id, "space"))).toEqual([
				"Other own",
				"Staff own",
			]);
			expect(titles(await list(team.admin.id, "all"))).toEqual([
				"Other own",
				"Staff own",
			]);
			expect((await list(team.headUser.id, "all")).status).toBe(403);
		});

		it("shows an empty Workspace as an empty list, never sample rows", async () => {
			const fresh = await createTeam();
			const res = await call(
				app,
				"GET",
				`/tasks?workspaceId=${fresh.workspace.id}&view=all`,
				{
					headers: await sessionFor(fresh.admin.id),
				},
			);
			expect(res.status).toBe(200);
			expect(res.data).toEqual([]);
		});
	});

	describe("moving and deleting", () => {
		let taskId: string;
		beforeEach(async () => {
			taskId = (
				await create(team.headUser.id, {
					mode: "assigned",
					assignedByMembershipId: id(team.headM.id),
					assigneeMembershipId: id(team.staffM.id),
				})
			).data.id;
		});

		it("lets only the assignee move it, and Done records the note and the time", async () => {
			const blocked = await req(team.headUser.id, "PATCH", `/tasks/${taskId}`, {
				status: "doing",
			});
			expect(blocked.status).toBe(403);
			const doing = await req(team.staffUser.id, "PATCH", `/tasks/${taskId}`, {
				status: "doing",
			});
			expect(doing.data.status).toBe("doing");
			const done = await req(team.staffUser.id, "PATCH", `/tasks/${taskId}`, {
				status: "done",
				completionNote: "<b>All sent</b>",
			});
			expect(done.data).toMatchObject({
				status: "done",
				completionNote: "All sent",
			});
			expect(done.data.completedAt).toBe(NOW);
		});

		it("rejects a note on anything but Done", async () => {
			const res = await req(team.staffUser.id, "PATCH", `/tasks/${taskId}`, {
				status: "doing",
				completionNote: "early",
			});
			expect(res.status).toBe(400);
		});

		it("lets the assigner or an Admin delete, not the assignee, and keeps a finished task", async () => {
			expect(
				(await req(team.staffUser.id, "DELETE", `/tasks/${taskId}`)).status,
			).toBe(403);
			await req(team.staffUser.id, "PATCH", `/tasks/${taskId}`, {
				status: "done",
			});
			expect(
				(await req(team.headUser.id, "DELETE", `/tasks/${taskId}`)).status,
			).toBe(409);
			const fresh = (await create(team.staffUser.id, { mode: "self" })).data.id;
			expect(
				(await req(team.admin.id, "DELETE", `/tasks/${fresh}`)).status,
			).toBe(200);
			expect(
				(
					await req(
						team.staffUser.id,
						"GET",
						`/tasks?workspaceId=${ws}&view=mine`,
					)
				).data.some((t: { id: string }) => t.id === fresh),
			).toBe(false);
		});
	});

	describe("raised from a report", () => {
		let reportId: string;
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
				accomplishments: LONG,
			});
			reportId = draft.data.id;
			await req(team.staffUser.id, "POST", `/reports/${reportId}/submit`);
		});

		it("lets the Head raise one for the author, and not the author", async () => {
			const raised = await req(
				team.headUser.id,
				"POST",
				`/reports/${reportId}/tasks`,
				{
					title: "Add the figures",
					dueAt: "2026-11-05",
				},
			);
			expect(raised.status).toBe(201);
			expect(raised.data).toMatchObject({
				reportId,
				assigneeMembershipId: id(team.staffM.id),
				assignedByMembershipId: id(team.headM.id),
			});
			const own = await req(
				team.staffUser.id,
				"POST",
				`/reports/${reportId}/tasks`,
				{
					title: "Self raise",
					dueAt: "2026-11-05",
				},
			);
			expect(own.status).toBe(403);
		});
	});

	describe("frozen into the report at submit", () => {
		it("carries open tasks and those finished in the cycle, and does not move afterwards", async () => {
			const open = (
				await create(team.staffUser.id, { mode: "self", title: "Open one" })
			).data.id;
			const doneNow = (
				await create(team.staffUser.id, {
					mode: "self",
					title: "Done this cycle",
				})
			).data.id;
			await req(team.staffUser.id, "PATCH", `/tasks/${doneNow}`, {
				status: "done",
			});
			const old = (
				await create(team.staffUser.id, {
					mode: "self",
					title: "Done long ago",
				})
			).data.id;
			await req(team.staffUser.id, "PATCH", `/tasks/${old}`, {
				status: "done",
			});
			await getDb().execute(
				sql`update tasks set completed_at = '2026-10-01T10:00:00Z' where id = ${Number(old)}`,
			);
			await create(other.user.id, { mode: "self", title: "Someone else's" });

			const period = await createPeriod(
				ws,
				"2026-10-26T00:00:00.000Z",
				"2026-11-01T23:59:59.000Z",
				"2026-11-02T17:00:00.000Z",
				"Week of 26 October",
			);
			const draft = await req(team.staffUser.id, "PATCH", "/reports/draft", {
				periodId: String(period.id),
				accomplishments: LONG,
			});
			const submitted = await req(
				team.staffUser.id,
				"POST",
				`/reports/${draft.data.id}/submit`,
			);
			const titles = (r: { data: { tasks: { title: string }[] } }) =>
				r.data.tasks.map((t) => t.title).sort();
			expect(titles(submitted)).toEqual(["Done this cycle", "Open one"]);
			expect(submitted.data.tasks[0]).toHaveProperty("assignedByName");

			await req(team.staffUser.id, "PATCH", `/tasks/${open}`, {
				status: "doing",
			});
			const read = await req(
				team.staffUser.id,
				"GET",
				`/reports/${draft.data.id}`,
			);
			const frozen = read.data.tasks.find(
				(t: { title: string }) => t.title === "Open one",
			);
			expect(frozen.status).toBe("todo");
		});

		it("answers an empty list for a report with no tasks", async () => {
			const period = await createPeriod(
				ws,
				"2026-10-26T00:00:00.000Z",
				"2026-11-01T23:59:59.000Z",
				"2026-11-02T17:00:00.000Z",
				"Week of 26 October",
			);
			const draft = await req(team.staffUser.id, "PATCH", "/reports/draft", {
				periodId: String(period.id),
				accomplishments: LONG,
			});
			const submitted = await req(
				team.staffUser.id,
				"POST",
				`/reports/${draft.data.id}/submit`,
			);
			expect(submitted.data.tasks).toEqual([]);
		});
	});
});
