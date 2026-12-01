/**
 * audit-and-notifications: the events that tell a person something, the envelope on the
 * notification and health routes, and the Admin's audit read.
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

type Item = {
	id: number;
	read: boolean;
	metadata: { kind: string; category: string; href: string };
};

describe("notifications and audit", () => {
	let app: Hono;
	let team: Awaited<ReturnType<typeof createTeam>>;
	let ws: number;
	let periodId: number;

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
		const res = await req(userId, "POST", `/reports/${draft.data.id}/submit`);
		expect(res.status).toBe(200);
		return draft.data.id as string;
	};
	const inbox = async (userId: number) =>
		(await req(userId, "GET", "/notifications")).data as {
			items: Item[];
			total: number;
		};
	const kinds = (items: Item[]) => items.map((n) => n.metadata.kind);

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
	});
	afterEach(() => vi.useRealTimers());

	describe("events", () => {
		it("tells the Head of the author's Space when a report is submitted, and not the author", async () => {
			await submitted(team.staffUser.id);

			const head = await inbox(team.headUser.id);
			expect(head.items).toHaveLength(1);
			expect(head.items[0]).toMatchObject({
				read: false,
				metadata: { kind: "report.submitted", category: "decisions" },
			});
			expect(head.items[0]?.metadata.href).toMatch(
				/^\/dashboard\/reports\/\d+$/,
			);
			expect((await inbox(team.staffUser.id)).items).toHaveLength(0);
			expect((await inbox(team.admin.id)).items).toHaveLength(0);
		});

		it("tells the Admins when the Space has no Head", async () => {
			const space = await createSpace(ws, "Field Operations");
			const user = await createUser();
			await addMember(ws, user.id, "staff", space.id);
			await submitted(user.id);
			expect((await inbox(team.admin.id)).items).toHaveLength(1);
			expect((await inbox(team.headUser.id)).items).toHaveLength(0);
		});

		it("counts unread, and read-all clears it", async () => {
			await submitted(team.staffUser.id);
			const before = await req(
				team.headUser.id,
				"GET",
				"/notifications/unread-count",
			);
			expect(before.data).toEqual({ count: 1 });
			await req(team.headUser.id, "POST", "/notifications/read-all");
			const after = await req(
				team.headUser.id,
				"GET",
				"/notifications/unread-count",
			);
			expect(after.data).toEqual({ count: 0 });
		});

		it("tells a person with an account that they were invited, and does not fail for a stranger", async () => {
			const known = await createUser({ email: "known.person@example.com" });
			const res = await req(
				team.admin.id,
				"POST",
				`/workspaces/${ws}/invitations`,
				{
					invitations: [
						{
							email: "known.person@example.com",
							role: "staff",
							spaceId: String(team.space.id),
						},
						{
							email: "nobody.yet@example.com",
							role: "staff",
							spaceId: String(team.space.id),
						},
					],
				},
			);
			expect(res.status).toBe(201);
			expect(kinds((await inbox(known.id)).items)).toEqual(["invitation.sent"]);
		});

		it("tells the inviter when the invitation is accepted", async () => {
			const person = await createUser({ email: "joiner@example.com" });
			const sent = await req(
				team.admin.id,
				"POST",
				`/workspaces/${ws}/invitations`,
				{
					invitations: [
						{
							email: "joiner@example.com",
							role: "staff",
							spaceId: String(team.space.id),
						},
					],
				},
			);
			const token = (sent.data[0].inviteUrl as string).split("/invite/")[1];
			const res = await req(person.id, "POST", "/invitations/accept", {
				token,
			});
			expect(res.status).toBe(200);
			expect(kinds((await inbox(team.admin.id)).items)).toContain(
				"member.joined",
			);
		});

		it("tells a member their role changed, and not the Admin who changed it", async () => {
			const second = await createSpace(ws, "Second Space");
			const res = await req(
				team.admin.id,
				"PATCH",
				`/workspaces/${ws}/members/${team.staffM.id}`,
				{ role: "head", spaceId: String(second.id) },
			);
			expect(res.status).toBe(200);
			expect(kinds((await inbox(team.staffUser.id)).items)).toEqual([
				"role.changed",
			]);
			expect((await inbox(team.admin.id)).items).toHaveLength(0);
		});

		it("never lets one person mark another person's notification read", async () => {
			await submitted(team.staffUser.id);
			const id = (await inbox(team.headUser.id)).items[0]?.id;
			const other = await req(
				team.staffUser.id,
				"PATCH",
				`/notifications/${id}/read`,
			);
			expect(other.data).toEqual({ updated: false });
			expect((await inbox(team.headUser.id)).items[0]?.read).toBe(false);
		});
	});

	describe("envelope", () => {
		it("wraps the notification list as { items, total, page, limit } inside data", async () => {
			const res = await req(team.staffUser.id, "GET", "/notifications");
			expect(res.json).toMatchObject({ status: 200, success: true });
			expect(typeof res.json.timestamp).toBe("string");
			expect(res.data).toEqual({ items: [], total: 0, page: 1, limit: 20 });
		});

		it("answers the health routes in the envelope, keeping message for monitors", async () => {
			for (const path of ["/auth/health", "/"]) {
				const res = await call(app, "GET", path);
				expect(res.json).toMatchObject({ status: 200, success: true });
				expect(typeof res.json.timestamp).toBe("string");
				expect(typeof res.data.message).toBe("string");
				expect(typeof res.json.message).toBe("string");
			}
		});
	});

	describe("GET /workspaces/:wsId/audit", () => {
		it("gives an Admin the Workspace rows, newest first, with the actor named", async () => {
			await submitted(team.staffUser.id);
			const res = await req(team.admin.id, "GET", `/workspaces/${ws}/audit`);
			expect(res.status).toBe(200);
			expect(res.data[0]).toMatchObject({ action: "report.submitted" });
			expect(res.data[0].actorName).toBe(
				`${team.staffUser.firstName} ${team.staffUser.lastName}`,
			);
			expect(Object.keys(res.data[0]).sort()).toEqual(
				["action", "actorName", "createdAt", "id", "summary", "target"].sort(),
			);
		});

		it("refuses a Head and a Staff member with 403, and a stranger with 404", async () => {
			expect(
				(await req(team.headUser.id, "GET", `/workspaces/${ws}/audit`)).status,
			).toBe(403);
			expect(
				(await req(team.staffUser.id, "GET", `/workspaces/${ws}/audit`)).status,
			).toBe(403);
			const stranger = await createUser();
			expect(
				(await req(stranger.id, "GET", `/workspaces/${ws}/audit`)).status,
			).toBe(404);
		});

		it("never shows another Workspace's rows", async () => {
			const other = await createTeam();
			await req(
				other.admin.id,
				"PATCH",
				`/workspaces/${other.workspace.id}/members/${other.staffM.id}`,
				{ active: false },
			);
			const res = await req(team.admin.id, "GET", `/workspaces/${ws}/audit`);
			expect(res.data).toEqual([]);
		});

		it("rejects a limit of 0", async () => {
			const res = await req(
				team.admin.id,
				"GET",
				`/workspaces/${ws}/audit?limit=0`,
			);
			expect(res.status).toBe(400);
		});
	});
});
