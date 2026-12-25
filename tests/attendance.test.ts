/**
 * Attendance (attendance-checkin): server-stamped check-in and check-out with a photo and a place,
 * one open record per member, role scope on the review list, audited photo links, the export.
 * The bucket is replaced; the database is real.
 */
import "./helpers/auth";
import { eq, sql } from "drizzle-orm";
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
import { attendanceRecords } from "@/modules/attendance/attendance.model";
import { audit_logs } from "@/modules/audit/audit-log.model";
import { buildExport } from "@/modules/export/export.builder";
import { memberships } from "@/modules/membership/membership.model";
import { workspaces } from "@/modules/workspace/workspace.model";
import { StorageService } from "@/services/storage.service";
import { buildApp, call } from "./helpers/app";
import { sessionFor } from "./helpers/auth";
import { resetTestDb, setupTestDb } from "./helpers/db";
import {
	addMember,
	createSpace,
	createTeam,
	createUser,
	createWorkspace,
} from "./helpers/factories";

const NOW = "2026-10-28T09:00:00.000Z";
const HERE = { latitude: 6.5244, longitude: 3.3792, accuracy: 12 };

describe("attendance", () => {
	let app: Hono;
	let team: Awaited<ReturnType<typeof createTeam>>;
	const base = () => `/workspaces/${team.workspace.id}/attendance`;
	const req = async (
		userId: number,
		method: string,
		path: string,
		body?: unknown,
	) =>
		call(app, method, `${base()}${path}`, {
			headers: await sessionFor(userId),
			body,
		});
	const photo = async (userId: number) =>
		(
			await req(userId, "POST", "/photo/presign", {
				contentType: "image/jpeg",
				size: 1000,
			})
		).data.key as string;
	const checkIn = async (userId: number, location: unknown = HERE) =>
		req(userId, "POST", "/check-in", {
			photoKey: await photo(userId),
			location,
		});
	const checkOut = async (userId: number, location: unknown = HERE) =>
		req(userId, "POST", "/check-out", {
			photoKey: await photo(userId),
			location,
		});

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});
	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(NOW));
		await resetTestDb();
		team = await createTeam();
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
	afterEach(() => vi.useRealTimers());

	describe("check in", () => {
		it("stamps the time itself and keeps the caller's own Space (AC1)", async () => {
			const res = await checkIn(team.staffUser.id);
			expect(res.status).toBe(201);
			expect(res.data.checkInAt).toBe(NOW);
			expect(res.data.open).toBe(true);
			expect(res.data.spaceId).toBe(String(team.space.id));
			expect(res.data.flags).toEqual([]);
		});

		it("refuses a time or a Space from the client (AC1)", async () => {
			const key = await photo(team.staffUser.id);
			for (const extra of [
				{ checkInAt: "2020-01-01T00:00:00Z" },
				{ spaceId: "99" },
			]) {
				const res = await req(team.staffUser.id, "POST", "/check-in", {
					photoKey: key,
					location: HERE,
					...extra,
				});
				expect(res.status).toBe(400);
			}
			expect(await getDb().select().from(attendanceRecords)).toHaveLength(0);
		});

		it("refuses a check in or out with no location, and flags a weak one but still saves (AC2)", async () => {
			expect((await checkIn(team.staffUser.id, null)).status).toBe(400);
			/* @info - Omitted, not null: a default parameter would put a place back. */
			const omitted = await req(team.staffUser.id, "POST", "/check-in", {
				photoKey: await photo(team.staffUser.id),
			});
			expect(omitted.status).toBe(400);
			expect(await getDb().select().from(attendanceRecords)).toHaveLength(0);
			const open = await checkIn(team.staffUser.id);
			expect(open.status).toBe(201);
			expect((await checkOut(team.staffUser.id, null)).status).toBe(400);
			await checkOut(team.staffUser.id);
			const weak = await checkIn(team.staffUser.id, { ...HERE, accuracy: 250 });
			expect(weak.data.flags).toEqual(["weak_location"]);
		});

		it("rejects an impossible coordinate (AC2)", async () => {
			const res = await checkIn(team.staffUser.id, { ...HERE, latitude: 95 });
			expect(res.status).toBe(400);
		});

		it("refuses a second check-in while one is open (AC3)", async () => {
			await checkIn(team.staffUser.id);
			const again = await checkIn(team.staffUser.id);
			expect(again.status).toBe(409);
			expect(await getDb().select().from(attendanceRecords)).toHaveLength(1);
		});

		it("creates exactly one row when two check-ins race (AC3)", async () => {
			const [a, b] = await Promise.all([
				checkIn(team.staffUser.id),
				checkIn(team.staffUser.id),
			]);
			expect([a.status, b.status].sort()).toEqual([201, 409]);
			expect(await getDb().select().from(attendanceRecords)).toHaveLength(1);
		});

		it("refuses a photo key from another member (AC5)", async () => {
			const theirs = await photo(team.headUser.id);
			const res = await req(team.staffUser.id, "POST", "/check-in", {
				photoKey: theirs,
				location: HERE,
			});
			expect(res.status).toBe(400);
			expect(res.error.photoKey).toBeTruthy();
			expect(await getDb().select().from(attendanceRecords)).toHaveLength(0);
		});

		it("refuses a traversal key and a wrong extension (AC5)", async () => {
			const own = await photo(team.staffUser.id);
			for (const key of [
				`${own}/../../x.jpg`,
				own.replace(/\.jpg$/, ".exe"),
				"x.jpg",
			]) {
				const res = await req(team.staffUser.id, "POST", "/check-in", {
					photoKey: key,
					location: HERE,
				});
				expect(res.status).toBe(400);
			}
		});

		it("refuses a bad photo type or size at presign (AC5)", async () => {
			expect(
				(
					await req(team.staffUser.id, "POST", "/photo/presign", {
						contentType: "application/pdf",
						size: 10,
					})
				).status,
			).toBe(400);
			expect(
				(
					await req(team.staffUser.id, "POST", "/photo/presign", {
						contentType: "image/png",
						size: 6 * 1024 * 1024,
					})
				).status,
			).toBe(400);
		});

		it("does not let an Admin check in, they have no Space (AC9)", async () => {
			const res = await req(team.admin.id, "POST", "/check-in", {
				photoKey: `reportlee/attendance/${team.workspace.id}/${team.adminM.id}/x.jpg`,
				location: HERE,
			});
			expect(res.status).toBe(400);
			expect(
				(
					await req(team.admin.id, "POST", "/photo/presign", {
						contentType: "image/jpeg",
						size: 10,
					})
				).status,
			).toBe(400);
			expect(await getDb().select().from(attendanceRecords)).toHaveLength(0);
		});

		it("refuses a removed or suspended member (AC9)", async () => {
			await getDb()
				.update(memberships)
				.set({ active: false })
				.where(eq(memberships.id, team.staffM.id));
			const removed = await req(team.staffUser.id, "POST", "/photo/presign", {
				contentType: "image/jpeg",
				size: 10,
			});
			expect([401, 403, 404]).toContain(removed.status);
			expect(await getDb().select().from(attendanceRecords)).toHaveLength(0);
		});
	});

	describe("check out", () => {
		it("closes the caller's own open record with the server time (AC4)", async () => {
			await checkIn(team.staffUser.id);
			vi.setSystemTime(new Date("2026-10-28T17:30:00.000Z"));
			const res = await checkOut(team.staffUser.id);
			expect(res.status).toBe(200);
			expect(res.data.checkOutAt).toBe("2026-10-28T17:30:00.000Z");
			expect(res.data.durationMinutes).toBe(510);
			expect(res.data.open).toBe(false);
		});

		it("answers 409 when nothing is open (AC4)", async () => {
			expect((await checkOut(team.staffUser.id)).status).toBe(409);
		});

		it("never touches a colleague's open record (AC4)", async () => {
			await checkIn(team.headUser.id);
			expect((await checkOut(team.staffUser.id)).status).toBe(409);
			const [row] = await getDb().select().from(attendanceRecords);
			expect(row?.checkOutAt).toBeNull();
		});

		it("keeps the weak flag of a check-out with a poor reading (AC2)", async () => {
			await checkIn(team.staffUser.id);
			const res = await checkOut(team.staffUser.id, { ...HERE, accuracy: 300 });
			expect(res.data.flags).toEqual(["out_weak_location"]);
		});

		it("lets a person check in again after checking out", async () => {
			await checkIn(team.staffUser.id);
			await checkOut(team.staffUser.id);
			expect((await checkIn(team.staffUser.id)).status).toBe(201);
		});
	});

	describe("my records", () => {
		it("lists only the caller's own", async () => {
			await checkIn(team.staffUser.id);
			await checkIn(team.headUser.id);
			const res = await req(team.staffUser.id, "GET", "/me");
			expect(res.status).toBe(200);
			expect(res.data.items).toHaveLength(1);
			expect(res.data.items[0].open).toBe(true);
		});

		it("rejects a backwards date range", async () => {
			const res = await req(
				team.staffUser.id,
				"GET",
				"/me?from=2026-10-29&to=2026-10-28",
			);
			expect(res.status).toBe(400);
		});

		it("reads a day in the Workspace time zone, not UTC", async () => {
			await getDb().execute(
				sql.raw(
					`update workspaces set time_zone = 'Pacific/Auckland' where id = ${team.workspace.id}`,
				),
			);
			await checkIn(team.staffUser.id); // 09:00Z is 22:00 on the 28th in Auckland
			const onDay = await req(
				team.staffUser.id,
				"GET",
				"/me?from=2026-10-28&to=2026-10-28",
			);
			expect(onDay.data.items).toHaveLength(1);
			const nextDay = await req(
				team.staffUser.id,
				"GET",
				"/me?from=2026-10-29&to=2026-10-29",
			);
			expect(nextDay.data.items).toHaveLength(0);
		});
	});

	describe("review list", () => {
		it("gives Staff 403 (AC6)", async () => {
			expect((await req(team.staffUser.id, "GET", "/")).status).toBe(403);
		});

		it("shows a Head only their own Space (AC6)", async () => {
			const designSpace = await createSpace(team.workspace.id, "Design");
			const other = await createUser();
			await addMember(team.workspace.id, other.id, "staff", designSpace.id);
			await checkIn(other.id);
			await checkIn(team.staffUser.id);
			const res = await req(team.headUser.id, "GET", "/");
			expect(res.status).toBe(200);
			expect(res.data.items).toHaveLength(1);
			expect(res.data.items[0].personName).toBeTypeOf("string");
			expect(JSON.stringify(res.data)).not.toContain("attendance/");
		});

		it("refuses a Head asking for another Space (AC6)", async () => {
			const res = await req(team.headUser.id, "GET", "/?spaceId=999");
			expect(res.status).toBe(403);
		});

		it("shows an Admin every Space (AC6)", async () => {
			await checkIn(team.staffUser.id);
			await checkIn(team.headUser.id);
			const res = await req(team.admin.id, "GET", "/");
			expect(res.data.items).toHaveLength(2);
		});

		it("gives an outsider 404 (AC6)", async () => {
			const stranger = await createUser();
			const ws = await createWorkspace(stranger.id);
			await addMember(ws.id, stranger.id, "admin");
			const res = await req(stranger.id, "GET", "/");
			expect(res.status).toBe(404);
		});
	});

	describe("corrections", () => {
		const WHY = "Forgot to check out";
		const patch = (userId: number, id: string, body: unknown) =>
			req(userId, "PATCH", `/${id}`, body);
		const shift = async () =>
			(await checkIn(team.staffUser.id)).data.id as string;

		it("lets an Admin correct a time and keeps the old value, reason and actor (AC4)", async () => {
			const id = await shift();
			const res = await patch(team.admin.id, id, {
				checkInAt: "2026-10-28T08:00:00.000Z",
				reason: WHY,
			});
			expect(res.status).toBe(200);
			expect(res.data.checkInAt).toBe("2026-10-28T08:00:00.000Z");
			expect(res.data.corrections).toHaveLength(1);
			expect(res.data.corrections[0].reason).toBe(WHY);
			expect(res.data.corrections[0].byName).not.toBe("");
			expect(res.data.corrections[0].before).toEqual({
				checkInAt: NOW,
				checkOutAt: null,
			});
			const audits = await getDb().select().from(audit_logs);
			expect(
				audits.filter((a) => a.action === "attendance.corrected"),
			).toHaveLength(1);
			const list = await req(team.admin.id, "GET", "/");
			expect(list.data.items[0].corrections[0].reason).toBe(WHY);
		});

		it("closes an open shift without inventing a check-out photo", async () => {
			const id = await shift();
			const res = await patch(team.admin.id, id, {
				checkOutAt: NOW,
				reason: WHY,
			});
			expect(res.data.open).toBe(false);
			expect(res.data.outPhoto).toBe(false);
		});

		it("gives a Head and Staff 403 and changes nothing (AC5)", async () => {
			const id = await shift();
			for (const who of [team.headUser.id, team.staffUser.id]) {
				const res = await patch(who, id, {
					checkInAt: "2026-10-28T08:00:00.000Z",
					reason: WHY,
				});
				expect(res.status).toBe(403);
			}
			const [row] = await getDb().select().from(attendanceRecords);
			expect(row?.checkInAt.toISOString()).toBe(NOW);
		});

		it("refuses a bad body with 400 (AC5)", async () => {
			const id = await shift();
			const bad = [
				{ checkInAt: "2026-10-28T08:00:00.000Z" },
				{ reason: WHY },
				{ checkInAt: "2026-10-28T10:00:00.000Z", reason: WHY },
				{ checkOutAt: "2026-10-28T07:00:00.000Z", reason: WHY },
				{ checkInAt: "yesterday", reason: WHY },
				{ checkInAt: NOW, reason: "abc" },
				{ checkInAt: NOW, reason: WHY, spaceId: "1" },
			];
			for (const body of bad) {
				const res = await patch(team.admin.id, id, body);
				expect(res.status, JSON.stringify(body)).toBe(400);
			}
		});

		it("says which time is wrong", async () => {
			const id = await shift();
			const res = await patch(team.admin.id, id, {
				checkOutAt: "2026-10-29T09:00:00.000Z",
				reason: WHY,
			});
			expect(res.status).toBe(400);
			expect(JSON.stringify(res)).toContain("checkOutAt");
			expect(JSON.stringify(res)).toContain("cannot be in the future");
		});

		it("refuses a correction in a read-only Workspace", async () => {
			const id = await shift();
			await getDb()
				.update(workspaces)
				.set({ readOnly: true })
				.where(eq(workspaces.id, team.workspace.id));
			const res = await patch(team.admin.id, id, {
				checkOutAt: NOW,
				reason: WHY,
			});
			expect(res.status).toBe(403);
		});

		it("gives 404 for another Workspace's record", async () => {
			const id = await shift();
			const other = await createTeam();
			const res = await call(
				app,
				"PATCH",
				`/workspaces/${other.workspace.id}/attendance/${id}`,
				{
					headers: await sessionFor(other.admin.id),
					body: { checkInAt: NOW, reason: WHY },
				},
			);
			expect(res.status).toBe(404);
		});
	});

	describe("photo links", () => {
		it("gives the owner a link and writes no audit entry", async () => {
			const rec = (await checkIn(team.staffUser.id)).data;
			const res = await req(
				team.staffUser.id,
				"GET",
				`/${rec.id}/photo?side=in`,
			);
			expect(res.status).toBe(200);
			expect(res.data.expiresInSeconds).toBe(300);
			/* @info - The number in the body must be the number the signed link really carries. */
			expect(
				vi
					.mocked(StorageService.getInstance().generatePresignedDownloadUrl)
					.mock.calls.at(-1)?.[0],
			).toMatchObject({ expiresIn: 300 });
			expect(
				await getDb()
					.select()
					.from(audit_logs)
					.where(eq(audit_logs.action, "attendance.photo_viewed")),
			).toHaveLength(0);
		});

		it("audits a Head opening a member's photo (AC7)", async () => {
			const rec = (await checkIn(team.staffUser.id)).data;
			const res = await req(
				team.headUser.id,
				"GET",
				`/${rec.id}/photo?side=in`,
			);
			expect(res.status).toBe(200);
			expect(res.data.expiresInSeconds).toBe(300);
			const rows = await getDb()
				.select()
				.from(audit_logs)
				.where(eq(audit_logs.action, "attendance.photo_viewed"));
			expect(rows).toHaveLength(1);
			expect(rows[0]?.actorMembershipId).toBe(team.headM.id);
		});

		it("hides a colleague's photo from Staff as 404", async () => {
			const colleague = await createUser();
			await addMember(team.workspace.id, colleague.id, "staff", team.space.id);
			const rec = (await checkIn(team.staffUser.id)).data;
			const res = await req(colleague.id, "GET", `/${rec.id}/photo?side=in`);
			expect(res.status).toBe(404);
		});

		it("gives 404 for the out photo of an open record", async () => {
			const rec = (await checkIn(team.staffUser.id)).data;
			expect(
				(await req(team.admin.id, "GET", `/${rec.id}/photo?side=out`)).status,
			).toBe(404);
		});
	});

	describe("export (AC8)", () => {
		it("lists records with places and no photo keys, and neutralises formulas", async () => {
			await checkIn(team.staffUser.id);
			await checkOut(team.staffUser.id);
			await getDb().execute(
				sql.raw(
					`update users set first_name = '=cmd' where id = ${team.staffUser.id}`,
				),
			);
			const built = await buildExport({
				kind: "attendance",
				format: "csv",
				workspaceId: team.workspace.id,
				from: "2026-10-28",
				to: "2026-10-28",
			});
			expect(built.rows).toBe(1);
			expect(built.body).toContain("6.5244");
			expect(built.body).not.toContain("attendance/");
			expect(built.body).not.toContain("bucket.test");
			expect(built.body).toContain("'=cmd");
		});

		it("is Admin only through the exports route", async () => {
			const res = await call(
				app,
				"POST",
				`/workspaces/${team.workspace.id}/exports`,
				{
					headers: await sessionFor(team.headUser.id),
					body: {
						kind: "attendance",
						format: "csv",
						from: "2026-10-28",
						to: "2026-10-28",
					},
				},
			);
			expect(res.status).toBe(403);
			expect(res.error.code).toBe("NOT_ADMIN");
		});
	});
});
