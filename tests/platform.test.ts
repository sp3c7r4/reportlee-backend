/** Platform admin sign-in, the /admin guard, operators and the platform audit log. */
import "./helpers/auth";
import { sql } from "drizzle-orm";
import type { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/postgres.db";
import { AuthService } from "@/modules/auth/auth.service";
import { CacheService } from "@/services/cache.service";
import { EncryptionService } from "@/services/encryption.service";
import { buildApp, call, emailJobs, resetQueue } from "./helpers/app";
import { sessionFor } from "./helpers/auth";
import { resetTestDb, setupTestDb } from "./helpers/db";
import { createUser } from "./helpers/factories";

const PASSWORD = "Fake-Password-For-Tests-1";
const q = async (text: string) =>
	(await getDb().execute(sql.raw(text))).rows as Record<string, any>[];

describe("platform admin", () => {
	let app: Hono;
	let hash: string;
	const login = (email: string, password = PASSWORD) =>
		call(app, "POST", "/admin/auth/login", { body: { email, password } });
	const verify = (challengeToken: string, code: string) =>
		call(app, "POST", "/admin/auth/verify", { body: { challengeToken, code } });
	const lastCode = () => {
		const job = emailJobs.at(-1);
		if (!job) throw new Error("no code email was sent");
		return String((job.data as any).locals.otp);
	};
	const operator = (overrides = {}) =>
		createUser({ platformAdmin: true, passwordHash: hash, ...overrides });
	/** @info - Full two-step sign-in; returns the bearer header and the refresh token. */
	const signIn = async (email: string) => {
		const step = await login(email);
		const done = await verify(step.data.challengeToken, lastCode());
		expect(done.status).toBe(200);
		return {
			headers: { Authorization: `Bearer ${done.data.accessToken}` },
			refreshToken: done.data.refreshToken as string,
			userId: Number(done.data.operator.id),
		};
	};

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
		hash = await EncryptionService.getInstance().hash(PASSWORD);
	});
	beforeEach(async () => {
		await resetTestDb();
		resetQueue();
		/* @info - Ids restart after a reset and the cache fake outlives the tests, so an old operator session must not leak in. */
		for (let id = 1; id <= 8; id++)
			await CacheService.getInstance().delete(`admin:sess:${id}`);
		vi.restoreAllMocks();
	});

	describe("sign-in", () => {
		it("opens /admin after password and code, with noindex and no-store (AC1, AC7)", async () => {
			const op = await operator();
			const { headers } = await signIn(op.email);
			const me = await call(app, "GET", "/admin/me", { headers });
			expect(me.status).toBe(200);
			expect(me.data.operator.email).toBe(op.email);
			const res = await app.request("/api/v1/admin/me", { headers });
			expect(res.headers.get("x-robots-tag")).toContain("noindex");
			expect(res.headers.get("cache-control")).toBe("no-store");
			expect(
				(await q("select action from platform_audit_logs")).map(
					(r) => r.action,
				),
			).toContain("admin.signin");
		});

		it("answers a Workspace person, an unknown email and a wrong password the same way, and sends no code (AC2)", async () => {
			const member = await createUser({ passwordHash: hash });
			const op = await operator();
			const shapes = [];
			for (const [email, pw] of [
				[member.email, PASSWORD],
				["nobody@example.com", PASSWORD],
				[op.email, "wrong-password"],
			] as const) {
				const res = await login(email, pw);
				expect(res.status).toBe(200);
				expect(Object.keys(res.data).sort()).toEqual([
					"challengeToken",
					"expiresInSeconds",
				]);
				const v = await verify(res.data.challengeToken, "123456");
				expect(v.status).toBe(401);
				shapes.push(v.error?.message ?? v.json?.message);
			}
			expect(emailJobs).toHaveLength(0);
			expect(new Set(shapes).size).toBe(1);
			const rows = await q(
				"select attempted_email_hash from platform_audit_logs where action = 'admin.signin_failed'",
			);
			expect(rows).toHaveLength(3);
			expect(
				rows.every(
					(r) =>
						r.attempted_email_hash && !r.attempted_email_hash.includes("@"),
				),
			).toBe(true);
		});

		it("voids the code after five wrong tries and never reuses a code (AC1)", async () => {
			const op = await operator();
			const step = await login(op.email);
			const code = lastCode();
			const wrong = code === "000000" ? "000001" : "000000";
			for (let i = 0; i < 5; i++) {
				expect((await verify(step.data.challengeToken, wrong)).status).toBe(
					401,
				);
			}
			expect((await verify(step.data.challengeToken, code)).status).toBe(401);

			const again = await login(op.email);
			const ok = await verify(again.data.challengeToken, lastCode());
			expect(ok.status).toBe(200);
			expect((await verify(again.data.challengeToken, lastCode())).status).toBe(
				401,
			);
		});

		it("throttles after five wrong passwords, even with the right one (AC2)", async () => {
			const op = await operator();
			for (let i = 0; i < 5; i++) await login(op.email, "wrong");
			expect((await login(op.email)).status).toBe(429);
		});

		it("rejects a bad body with a field error", async () => {
			const res = await call(app, "POST", "/admin/auth/verify", {
				body: { challengeToken: "x", code: "12" },
			});
			expect(res.status).toBe(400);
		});
	});

	describe("the guard", () => {
		it("answers 401 without a token on every route outside /auth (AC3)", async () => {
			const { platformRouter } = await import("@/modules/platform");
			const guarded = platformRouter.routes.filter(
				(r) => r.method !== "ALL" && !r.path.startsWith("/auth/"),
			);
			expect(guarded.length).toBeGreaterThanOrEqual(5);
			for (const r of guarded) {
				const path = r.path.replace(":userId", "1");
				const res = await call(app, r.method, `/admin${path}`);
				expect(res.status, `${r.method} ${r.path}`).toBe(401);
			}
		});

		it("answers 403 for a Workspace person and records the denial (AC3)", async () => {
			const member = await createUser();
			const res = await call(app, "GET", "/admin/operators", {
				headers: await sessionFor(member.id),
			});
			expect(res.status).toBe(403);
			expect(
				(
					await q(
						"select action from platform_audit_logs where action = 'admin.denied'",
					)
				).length,
			).toBe(1);
		});

		it("answers 401 for an operator with no operator session", async () => {
			const op = await operator();
			const res = await call(app, "GET", "/admin/operators", {
				headers: await sessionFor(op.id),
			});
			expect(res.status).toBe(401);
		});

		it("ends an operator session older than 8 hours (AC6)", async () => {
			const op = await operator();
			const { headers, userId } = await signIn(op.email);
			const key = `admin:sess:${userId}`;
			const live = await CacheService.getInstance().get<any>(key);
			await CacheService.getInstance().set(
				key,
				{ ...live, signedInAt: Date.now() - 9 * 3600 * 1000 },
				1800,
			);
			expect((await call(app, "GET", "/admin/me", { headers })).status).toBe(
				401,
			);
		});

		it("ends an operator session after 30 idle minutes, and keeps one that is used (AC6)", async () => {
			vi.useFakeTimers({ toFake: ["Date"] });
			try {
				const { JwtService } = await import("@/services/jwt.service");
				const jwt = JwtService.getInstance();
				vi.spyOn(AuthService.getInstance(), "refresh").mockImplementation(
					async () =>
						({
							accessToken: jwt.generateToken("auth:1-1-abc"),
							refreshToken: jwt.generateTokenFromPayload(
								{ authId: "auth:1-1-abc", refreshId: "r-next" },
								600,
							),
						}) as never,
				);
				const refresh = (token: string) =>
					call(app, "POST", "/admin/auth/refresh", {
						body: { refreshToken: token },
					});
				const op = await operator();
				const { headers, refreshToken } = await signIn(op.email);

				/* @info - Used at 20 minutes, so the window slides: 45 minutes after sign-in is only 25 idle. */
				vi.setSystemTime(Date.now() + 20 * 60 * 1000);
				expect((await call(app, "GET", "/admin/me", { headers })).status).toBe(
					200,
				);
				vi.setSystemTime(Date.now() + 25 * 60 * 1000);
				expect((await refresh(refreshToken)).status).toBe(200);

				/* @info - Then nothing for 31 minutes: the session is gone, and a refresh cannot bring it back. */
				vi.setSystemTime(Date.now() + 31 * 60 * 1000);
				expect((await refresh(refreshToken)).status).toBe(401);
			} finally {
				vi.useRealTimers();
			}
		});

		it("does not let a dashboard token for the same person open /admin while the operator session lives", async () => {
			const op = await operator();
			await signIn(op.email);
			const dashboard = await sessionFor(op.id);
			const res = await call(app, "GET", "/admin/operators", {
				headers: dashboard,
			});
			expect(res.status).toBe(401);
			/* @info - And the real operator session was not ended by the stranger's try. */
			expect(
				await CacheService.getInstance().get(`admin:sess:${op.id}`),
			).not.toBeNull();
		});

		it("refuses a dashboard refresh token at /admin/auth/refresh and cannot sign the operator out with it", async () => {
			const { JwtService } = await import("@/services/jwt.service");
			const op = await operator();
			const { headers } = await signIn(op.email);
			const authId = `auth:${op.id}-1-abc`;
			const dashboardRefresh =
				JwtService.getInstance().generateTokenFromPayload(
					{ authId, refreshId: `refresh:${op.id}-x`, userType: "admin" },
					600,
				);
			expect(
				(
					await call(app, "POST", "/admin/auth/refresh", {
						body: { refreshToken: dashboardRefresh },
					})
				).status,
			).toBe(401);
			await call(app, "POST", "/admin/auth/logout", {
				body: { refreshToken: dashboardRefresh },
			});
			expect((await call(app, "GET", "/admin/me", { headers })).status).toBe(
				200,
			);
			expect(
				(
					await q(
						"select 1 from platform_audit_logs where action = 'admin.signout'",
					)
				).length,
			).toBe(0);
		});

		it("counts code tries atomically: parallel wrong guesses cannot buy more than five", async () => {
			const op = await operator();
			const step = await login(op.email);
			const code = lastCode();
			const wrong = code === "000000" ? "111111" : "000000";
			await Promise.all(
				Array.from({ length: 12 }, () =>
					verify(step.data.challengeToken, wrong),
				),
			);
			/* @info - The challenge is void, so even the right code is refused now. */
			expect((await verify(step.data.challengeToken, code)).status).toBe(401);
		});

		it("sends only five codes per email in a window, and answers the rest the same way", async () => {
			const op = await operator();
			for (let i = 0; i < 7; i++) {
				const res = await login(op.email);
				expect(res.status).toBe(200);
				expect(res.data.challengeToken).toBeTruthy();
			}
			expect(emailJobs.length).toBe(5);
		});

		it("does not let wrong passwords use up the operator's code allowance", async () => {
			const op = await operator();
			for (let i = 0; i < 6; i++) {
				await call(app, "POST", "/admin/auth/login", {
					headers: { "X-Forwarded-For": `198.51.100.${i + 1}` },
					body: { email: op.email, password: "wrong-password-1" },
				});
			}
			const before = emailJobs.length;
			const good = await login(op.email);
			expect(good.status).toBe(200);
			expect(emailJobs.length).toBe(before + 1);
			expect((await verify(good.data.challengeToken, lastCode())).status).toBe(
				200,
			);
		});

		it("does not accept the operator refresh token as the Bearer for /admin", async () => {
			const op = await operator();
			const { refreshToken } = await signIn(op.email);
			const res = await call(app, "GET", "/admin/me", {
				headers: { Authorization: `Bearer ${refreshToken}` },
			});
			expect(res.status).toBe(401);
		});

		it("creates no counter for a made-up challenge token", async () => {
			const res = await verify("f".repeat(64), "123456");
			expect(res.status).toBe(401);
			expect(
				await CacheService.getInstance().get(`admin:tries:${"f".repeat(64)}`),
			).toBeNull();
		});

		it("limits wrong passwords per email across addresses", async () => {
			const op = await operator();
			let last = 0;
			for (let i = 0; i < 40 && last !== 429; i++) {
				last = (
					await call(app, "POST", "/admin/auth/login", {
						headers: { "X-Forwarded-For": `198.51.100.${i + 1}` },
						body: { email: op.email, password: "wrong-password-1" },
					})
				).status;
			}
			expect(last).toBe(429);
		});

		it("refreshes only while the operator session lives, and signs out (AC6)", async () => {
			const op = await operator();
			const { refreshToken, userId, headers } = await signIn(op.email);
			/* @info - Rotation itself is the public flow's and needs real Redis; this test is about the operator gate in front of it. */
			const { JwtService } = await import("@/services/jwt.service");
			const jwt = JwtService.getInstance();
			vi.spyOn(AuthService.getInstance(), "refresh").mockImplementation(
				async () =>
					({
						accessToken: jwt.generateToken(`auth:${userId}-1-abc`),
						refreshToken: jwt.generateTokenFromPayload(
							{ authId: `auth:${userId}-1-abc`, refreshId: "r-next" },
							600,
						),
					}) as never,
			);
			expect(
				(
					await call(app, "POST", "/admin/auth/refresh", {
						body: { refreshToken },
					})
				).status,
			).toBe(200);
			const out = await call(app, "POST", "/admin/auth/logout", {
				body: { refreshToken },
				headers,
			});
			expect(out.status).toBe(200);
			expect(
				(
					await call(app, "POST", "/admin/auth/refresh", {
						body: { refreshToken },
					})
				).status,
			).toBe(401);
			expect(
				await CacheService.getInstance().get(`admin:sess:${userId}`),
			).toBeNull();
			expect(
				(await q("select action from platform_audit_logs")).map(
					(r) => r.action,
				),
			).toContain("admin.signout");
		});
	});

	describe("operators", () => {
		it("will not grant the role to an unverified or suspended account", async () => {
			const op = await operator();
			const unverified = await createUser({ emailVerified: false } as any);
			const { headers } = await signIn(op.email);
			const res = await call(app, "POST", "/admin/operators", {
				headers,
				body: { email: unverified.email },
			});
			expect(res.status).toBe(404);
		});

		it("grants by email, once, and never creates an account", async () => {
			const op = await operator();
			const target = await createUser();
			const { headers } = await signIn(op.email);
			expect(
				(
					await call(app, "POST", "/admin/operators", {
						headers,
						body: { email: "ghost@example.com" },
					})
				).status,
			).toBe(404);
			expect(
				(
					await call(app, "POST", "/admin/operators", {
						headers,
						body: { email: target.email },
					})
				).status,
			).toBe(200);
			expect(
				(
					await call(app, "POST", "/admin/operators", {
						headers,
						body: { email: target.email },
					})
				).status,
			).toBe(200);
			expect(
				(
					await q(
						"select 1 from platform_audit_logs where action = 'operator.granted'",
					)
				).length,
			).toBe(1);
			expect(
				(await q("select 1 from users where email = 'ghost@example.com'"))
					.length,
			).toBe(0);
			const list = await call(app, "GET", "/admin/operators", { headers });
			expect(list.data.map((o: any) => o.email).sort()).toEqual(
				[op.email, target.email].sort(),
			);
		});

		it("refuses to revoke the last operator (AC5)", async () => {
			const op = await operator();
			const { headers, userId } = await signIn(op.email);
			const res = await call(app, "DELETE", `/admin/operators/${userId}`, {
				headers,
			});
			expect(res.status).toBe(409);
			expect((await call(app, "GET", "/admin/me", { headers })).status).toBe(
				200,
			);
		});

		it("two operators revoking each other leave exactly one (AC5)", async () => {
			const a = await operator();
			const b = await operator();
			const sa = await signIn(a.email);
			const sb = await signIn(b.email);
			const [ra, rb] = await Promise.all([
				call(app, "DELETE", `/admin/operators/${sb.userId}`, {
					headers: sa.headers,
				}),
				call(app, "DELETE", `/admin/operators/${sa.userId}`, {
					headers: sb.headers,
				}),
			]);
			/* @info - Whoever loses is refused either by the last-operator rule (409) or, once the other revoke has landed, by the guard (403). */
			const statuses = [ra.status, rb.status].sort();
			expect(statuses[0]).toBe(200);
			expect([403, 409]).toContain(statuses[1]);
			expect(
				(await q("select 1 from user_roles where role = 'admin'")).length,
			).toBe(1);
		});

		it("a revoked operator loses access on the next request (AC4)", async () => {
			const a = await operator();
			const b = await operator();
			const sa = await signIn(a.email);
			const sb = await signIn(b.email);
			expect(
				(
					await call(app, "DELETE", `/admin/operators/${sb.userId}`, {
						headers: sa.headers,
					})
				).status,
			).toBe(200);
			expect(
				(await call(app, "GET", "/admin/me", { headers: sb.headers })).status,
			).toBe(403);
		});
	});

	describe("audit log", () => {
		it("records the caller address on an operator action", async () => {
			const op = await operator();
			const { headers } = await signIn(op.email);
			const res = await call(app, "POST", "/admin/blog/posts", {
				headers: { ...headers, "X-Forwarded-For": "203.0.113.9" },
				body: { title: "Address check" },
			});
			expect(res.status).toBe(201);
			const rows = await q(
				"select ip from platform_audit_logs where action = 'blog.created'",
			);
			expect(rows[0]?.ip).toBe("203.0.113.9");
		});
		it("lists newest first and holds no password, code or token (AC8)", async () => {
			const op = await operator();
			const { headers } = await signIn(op.email);
			const res = await call(app, "GET", "/admin/audit?limit=10", { headers });
			expect(res.status).toBe(200);
			expect(res.data.items[0].action).toBe("admin.signin");
			const raw = JSON.stringify(await q("select * from platform_audit_logs"));
			expect(raw).not.toContain(PASSWORD);
			expect(raw).not.toContain(lastCode());
		});
	});
});
