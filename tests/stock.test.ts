/**
 * Materials and orders: roles, Space scope, stock from movements, one receive, order states and numbers,
 * no prices, queued email with recipient rules, audit and export.
 */
import "./helpers/auth";
import type { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/postgres.db";
import { audit_logs as auditLogs } from "@/modules/audit/audit-log.model";
import { buildExport } from "@/modules/export/export.builder";
import { CacheService } from "@/services/cache.service";
import { buildApp, call, emailJobs, resetQueue } from "./helpers/app";
import { sessionFor } from "./helpers/auth";
import { resetTestDb, setupTestDb } from "./helpers/db";
import {
	addMember,
	createSpace,
	createTeam,
	createUser,
} from "./helpers/factories";

describe("materials and orders", () => {
	let app: Hono;
	let team: Awaited<ReturnType<typeof createTeam>>;
	let counts: Map<string, number>;
	const ws = () => team.workspace.id;
	const r = async (
		userId: number,
		method: string,
		path: string,
		body?: unknown,
	) =>
		call(app, method, `/workspaces/${ws()}${path}`, {
			headers: await sessionFor(userId),
			body,
		});
	const head = () => team.headUser.id;
	const staff = () => team.staffUser.id;
	const admin = () => team.admin.id;
	const spaceBody = () => ({ spaceId: String(team.space.id) });

	const material = async (name = "Cement", unit = "bag") =>
		(await r(head(), "POST", "/materials", { name, unit })).data.id as string;
	const supplier = async (withEmail = true) =>
		(
			await r(head(), "POST", "/suppliers", {
				name: "Acme Supply",
				...(withEmail && { email: "sales@example.com" }),
			})
		).data.id as string;
	const delivery = async (
		materialId: string,
		supplierId: string,
		qty = "10",
		extra = {},
	) =>
		(
			await r(staff(), "POST", "/deliveries", {
				supplierId,
				lines: [{ materialId, quantity: qty }],
				...extra,
			})
		).data.id as string;
	const onHand = async (materialId: string) =>
		(await r(staff(), "GET", "/stock")).data.find(
			(s: { materialId: string }) => s.materialId === materialId,
		)?.onHand as string;
	const order = async (
		materialId: string,
		supplierId: string,
		by = staff(),
		qty = "10",
	) =>
		(
			await r(by, "POST", "/orders", {
				supplierId,
				lines: [{ materialId, quantity: qty }],
				...(by === admin() ? spaceBody() : {}),
			})
		).data;
	const toSent = async (o: { id: string }) => {
		await r(staff(), "POST", `/orders/${o.id}/submit`);
		await r(head(), "POST", `/orders/${o.id}/approve`);
		return r(head(), "POST", `/orders/${o.id}/send`);
	};

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});
	beforeEach(async () => {
		vi.restoreAllMocks();
		await resetTestDb();
		resetQueue();
		counts = new Map();
		(
			CacheService.getInstance() as unknown as { getRedisClient: () => unknown }
		).getRedisClient = () => ({
			incr: async (k: string) => {
				counts.set(k, (counts.get(k) ?? 0) + 1);
				return counts.get(k);
			},
			expire: async () => 1,
		});
		team = await createTeam();
	});

	it("AC1: Staff cannot write the catalog, Heads can, names are unique, archived stay off the list", async () => {
		expect(
			(await r(staff(), "POST", "/materials", { name: "Sand", unit: "t" }))
				.status,
		).toBe(403);
		expect(
			(await r(staff(), "POST", "/suppliers", { name: "Acme Supply" })).status,
		).toBe(403);
		const id = await material("Sand", "t");
		expect(
			(await r(head(), "POST", "/materials", { name: "sand", unit: "t" }))
				.status,
		).toBe(409);
		expect(
			(
				await r(head(), "POST", "/materials", {
					name: "Gravel",
					unit: "t",
					price: 4,
				})
			).status,
		).toBe(400);
		expect((await r(staff(), "GET", "/materials")).data).toHaveLength(1);
		expect((await r(head(), "POST", `/materials/${id}/archive`)).status).toBe(
			200,
		);
		expect((await r(staff(), "GET", "/materials")).data).toHaveLength(0);
	});

	it("AC2 and AC3: on hand is received plus adjusted minus used, and over-use is allowed and flagged", async () => {
		const m = await material();
		const s = await supplier();
		const d = await delivery(m, s, "10");
		expect((await r(staff(), "POST", `/deliveries/${d}/receive`)).status).toBe(
			200,
		);
		expect(await onHand(m)).toBe("10.000");
		expect(
			(await r(staff(), "POST", "/stock/use", { materialId: m, quantity: "4" }))
				.data.onHand,
		).toBe("6.000");
		expect(
			(
				await r(staff(), "POST", "/stock/adjust", {
					materialId: m,
					quantity: "-1",
					reason: "Count",
				})
			).status,
		).toBe(403);
		const adj = await r(head(), "POST", "/stock/adjust", {
			materialId: m,
			quantity: "-1",
			reason: "Counted",
		});
		expect(adj.data.onHand).toBe("5.000");
		const over = await r(staff(), "POST", "/stock/use", {
			materialId: m,
			quantity: "8",
		});
		expect(over.status).toBe(201);
		expect(over.data).toMatchObject({ onHand: "-3.000", negative: true });
	});

	it("AC4: two parallel receives give one success, one 409, one movement per line", async () => {
		const m = await material();
		const d = await delivery(m, await supplier(), "7");
		const both = await Promise.all([
			r(staff(), "POST", `/deliveries/${d}/receive`),
			r(head(), "POST", `/deliveries/${d}/receive`),
		]);
		expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
		expect(await onHand(m)).toBe("7.000");
	});

	it("AC5: a disputed note moves no stock and shows its reason", async () => {
		const m = await material();
		const d = await delivery(m, await supplier());
		const res = await r(staff(), "POST", `/deliveries/${d}/dispute`, {
			reason: "Short by two bags",
		});
		expect(res.data).toMatchObject({
			status: "disputed",
			disputeReason: "Short by two bags",
		});
		expect(await onHand(m)).toBe("0.000");
		expect((await r(staff(), "POST", `/deliveries/${d}/receive`)).status).toBe(
			409,
		);
	});

	it("AC6: a part delivery keeps the order sent until every line is complete", async () => {
		const m = await material();
		const s = await supplier();
		const o = await order(m, s, staff(), "10");
		expect((await toSent(o)).status).toBe(200);
		const d1 = await delivery(m, s, "6", { orderId: o.id });
		await r(staff(), "POST", `/deliveries/${d1}/receive`);
		let read = (await r(staff(), "GET", `/orders/${o.id}`)).data;
		expect(read.status).toBe("sent");
		expect(read.lines[0].received).toBe("6.000");
		const d2 = await delivery(m, s, "4", { orderId: o.id });
		await r(staff(), "POST", `/deliveries/${d2}/receive`);
		read = (await r(staff(), "GET", `/orders/${o.id}`)).data;
		expect(read.status).toBe("received");
	});

	it("AC7: a line with a unitPrice is a 400 and nothing is stored", async () => {
		const m = await material();
		const s = await supplier();
		const res = await r(staff(), "POST", "/orders", {
			supplierId: s,
			lines: [{ materialId: m, quantity: "1", unitPrice: 5 }],
		});
		expect(res.status).toBe(400);
		expect((await r(staff(), "GET", "/orders")).data.items).toHaveLength(0);
	});

	it("AC8: nobody approves their own order, sending needs approval, and states do not run backwards", async () => {
		const m = await material();
		const s = await supplier();
		const mine = (
			await r(head(), "POST", "/orders", {
				supplierId: s,
				lines: [{ materialId: m, quantity: "1" }],
			})
		).data;
		await r(head(), "POST", `/orders/${mine.id}/submit`);
		expect((await r(head(), "POST", `/orders/${mine.id}/approve`)).status).toBe(
			403,
		);
		expect((await r(head(), "POST", `/orders/${mine.id}/send`)).status).toBe(
			409,
		);
		/* @info - A different person, the Workspace Admin, approves it. */
		expect(
			(await r(admin(), "POST", `/orders/${mine.id}/approve`)).data.status,
		).toBe("approved");
		expect(
			(await r(admin(), "POST", `/orders/${mine.id}/approve`)).status,
		).toBe(409);
		expect(
			(await r(staff(), "POST", `/orders/${mine.id}/approve`)).status,
		).toBe(403);
		const back = await order(m, s);
		await r(staff(), "POST", `/orders/${back.id}/submit`);
		const returned = await r(head(), "POST", `/orders/${back.id}/return`, {
			reason: "Wrong supplier",
		});
		expect(returned.data).toMatchObject({
			status: "draft",
			reason: "Wrong supplier",
		});
	});

	it("AC9: two orders at the same moment get different, ordered numbers", async () => {
		const m = await material();
		const s = await supplier();
		const made = await Promise.all([order(m, s), order(m, s), order(m, s)]);
		expect(made.map((o) => o.number).sort()).toEqual([
			"PO-0001",
			"PO-0002",
			"PO-0003",
		]);
	});

	it("AC10: sending queues an email to the supplier and a supplier with no address blocks the send", async () => {
		const m = await material();
		const o = await order(m, await supplier());
		expect((await toSent(o)).status).toBe(200);
		expect(emailJobs).toHaveLength(1);
		expect(emailJobs[0]?.data.message.to).toBe("sales@example.com");
		expect(emailJobs[0]?.data.locals.lines[0]).toMatchObject({
			name: "Cement",
			quantity: "10.000",
		});

		const bare = await order(m, await supplier(false));
		await r(staff(), "POST", `/orders/${bare.id}/submit`);
		await r(head(), "POST", `/orders/${bare.id}/approve`);
		expect((await r(head(), "POST", `/orders/${bare.id}/send`)).status).toBe(
			400,
		);
		expect((await r(staff(), "GET", `/orders/${bare.id}`)).data.status).toBe(
			"approved",
		);
	});

	it("AC11: email goes only to the supplier or a Member, and the 51st in a day is a 429", async () => {
		const m = await material();
		const o = await order(m, await supplier());
		await toSent(o);
		emailJobs.length = 0;
		const outsider = await createUser();
		const otherWs = await createTeam();
		const stranger = await addMember(
			otherWs.workspace.id,
			outsider.id,
			"staff",
			otherWs.space.id,
		);
		expect(
			(
				await r(head(), "POST", `/orders/${o.id}/email`, {
					to: String(stranger.id),
				})
			).status,
		).toBe(400);
		expect(
			(
				await r(head(), "POST", `/orders/${o.id}/email`, {
					to: "someone@example.com",
				})
			).status,
		).toBe(400);
		expect(emailJobs).toHaveLength(0);
		expect(
			(
				await r(head(), "POST", `/orders/${o.id}/email`, {
					to: String(team.staffM.id),
				})
			).status,
		).toBe(202);
		for (const k of counts.keys()) counts.set(k, 50);
		expect(
			(await r(head(), "POST", `/orders/${o.id}/email`, { to: "supplier" }))
				.status,
		).toBe(429);
	});

	it("AC12: Space and Workspace scope", async () => {
		const m = await material();
		const s = await supplier();
		const other = await createSpace(ws(), "Other");
		const outsiderUser = await createUser();
		const outsider = await addMember(ws(), outsiderUser.id, "staff", other.id);
		void outsider;
		const o = await order(m, s);
		expect((await r(outsiderUser.id, "GET", `/orders/${o.id}`)).status).toBe(
			403,
		);
		expect(
			(
				await r(outsiderUser.id, "POST", "/stock/use", {
					spaceId: String(team.space.id),
					materialId: m,
					quantity: "1",
				})
			).status,
		).toBe(403);
		expect(
			(await r(outsiderUser.id, "GET", "/orders")).data.items,
		).toHaveLength(0);
		const foreign = await createTeam();
		const res = await call(
			app,
			"GET",
			`/workspaces/${foreign.workspace.id}/orders/${o.id}`,
			{
				headers: await sessionFor(staff()),
			},
		);
		expect(res.status).toBe(404);
		const own = await createTeam();
		const asOwn = await call(
			app,
			"GET",
			`/workspaces/${own.workspace.id}/orders/${o.id}`,
			{
				headers: await sessionFor(own.admin.id),
			},
		);
		expect(asOwn.status).toBe(404);
	});

	it("AC13: state changes are audited", async () => {
		const m = await material();
		const o = await order(m, await supplier());
		await toSent(o);
		const d = await delivery(m, await supplier());
		await r(staff(), "POST", `/deliveries/${d}/receive`);
		const actions = (await getDb().select().from(auditLogs)).map(
			(a) => a.action,
		);
		for (const a of [
			"material.created",
			"supplier.created",
			"order.created",
			"order.submitted",
			"order.approved",
			"order.sent",
			"delivery.created",
			"delivery.received",
		])
			expect(actions).toContain(a);
	});

	it("review fixes: lines-only edits work, duplicate materials are refused, other-Space stock is 403, draft orders cannot be emailed", async () => {
		const m = await material();
		const m2 = await material("Sand", "t");
		const s = await supplier();
		const o = await order(m, s);
		const edited = await r(staff(), "PATCH", `/orders/${o.id}`, {
			lines: [{ materialId: m2, quantity: "3" }],
		});
		expect(edited.status).toBe(200);
		expect(edited.data.lines).toHaveLength(1);
		expect(edited.data.lines[0].name).toBe("Sand");
		expect((await r(head(), "PATCH", `/materials/${m}`, {})).status).toBe(200);
		const d = await delivery(m, s, "2");
		expect(
			(
				await r(staff(), "PATCH", `/deliveries/${d}`, {
					lines: [{ materialId: m2, quantity: "1" }],
				})
			).status,
		).toBe(200);
		const dup = await r(staff(), "POST", "/orders", {
			supplierId: s,
			lines: [
				{ materialId: m, quantity: "1" },
				{ materialId: m, quantity: "2" },
			],
		});
		expect(dup.status).toBe(400);
		const other = await createSpace(ws(), "Other");
		expect((await r(staff(), "GET", `/stock?spaceId=${other.id}`)).status).toBe(
			403,
		);
		expect((await r(admin(), "GET", `/stock?spaceId=${other.id}`)).status).toBe(
			200,
		);
		expect(
			(await r(head(), "POST", `/orders/${o.id}/email`, { to: "supplier" }))
				.status,
		).toBe(409);
		expect(emailJobs).toHaveLength(0);
	});

	it("tells the caller whether the supplier email was queued, and audits every state change with actor and target", async () => {
		const m = await material();
		const s = await supplier();
		const o = await order(m, s);
		await r(staff(), "POST", `/orders/${o.id}/submit`);
		await r(head(), "POST", `/orders/${o.id}/return`, {
			reason: "Wrong quantity",
		});
		await r(staff(), "POST", `/orders/${o.id}/cancel`, {
			reason: "Not needed",
		});
		const o2 = await order(m, s);
		await r(staff(), "POST", `/orders/${o2.id}/submit`);
		await r(head(), "POST", `/orders/${o2.id}/approve`);
		counts.set(
			`stock:email:${ws()}:${new Date().toISOString().slice(0, 10)}`,
			50,
		);
		const sent = await r(head(), "POST", `/orders/${o2.id}/send`);
		expect(sent.status).toBe(200);
		expect(sent.data.emailQueued).toBe(false);
		expect(sent.data.status).toBe("sent");
		await r(staff(), "POST", "/stock/use", { materialId: m, quantity: "1" });
		await r(head(), "POST", "/stock/adjust", {
			materialId: m,
			quantity: "2",
			reason: "Count",
		});
		const d = await delivery(m, s);
		await r(staff(), "POST", `/deliveries/${d}/dispute`, { reason: "Short" });
		await r(head(), "POST", `/materials/${m}/archive`);
		const rows = await getDb().select().from(auditLogs);
		const by = (a: string) => rows.find((x) => x.action === a);
		expect(by("order.returned")).toMatchObject({
			actorMembershipId: team.headM.id,
			target: `order:${o.id}`,
		});
		expect(by("order.cancelled")).toMatchObject({
			actorMembershipId: team.staffM.id,
			target: `order:${o.id}`,
		});
		expect(by("stock.used")).toMatchObject({
			actorMembershipId: team.staffM.id,
			target: `material:${m}`,
		});
		expect(by("stock.adjusted")).toMatchObject({
			actorMembershipId: team.headM.id,
		});
		expect(by("delivery.disputed")).toMatchObject({ target: `delivery:${d}` });
		expect(by("material.archived")).toMatchObject({ target: `material:${m}` });
	});

	it("the 50th email of the day goes and the 51st does not", async () => {
		const m = await material();
		const o = await order(m, await supplier());
		await toSent(o);
		emailJobs.length = 0;
		for (const k of counts.keys()) counts.set(k, 48);
		expect(
			(await r(head(), "POST", `/orders/${o.id}/email`, { to: "supplier" }))
				.status,
		).toBe(202);
		expect(
			(await r(head(), "POST", `/orders/${o.id}/email`, { to: "supplier" }))
				.status,
		).toBe(202);
		expect(emailJobs).toHaveLength(2);
		expect(
			(await r(head(), "POST", `/orders/${o.id}/email`, { to: "supplier" }))
				.status,
		).toBe(429);
		expect(emailJobs).toHaveLength(2);
	});

	it("AC14: CSV exports neutralise formula cells and carry no prices", async () => {
		const m = await material("=SUM(A1)", "bag");
		const s = await supplier();
		await r(staff(), "POST", "/stock/use", { materialId: m, quantity: "1" });
		const built = await buildExport({
			kind: "stock",
			format: "csv",
			workspaceId: ws(),
			from: "2026-01-01",
			to: "2026-12-31",
		});
		expect(built.body).toContain("'=SUM(A1)");
		expect(built.body).not.toMatch(/price|total/i);
		await order(m, s);
		const orders = await buildExport({
			kind: "orders",
			format: "csv",
			workspaceId: ws(),
			from: "2020-01-01",
			to: "2099-12-31",
		});
		expect(orders.rows).toBe(1);
		expect(orders.body).toContain("PO-0001");
	});
});
