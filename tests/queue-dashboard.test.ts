import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { EnvSchema } from "@/config/env";
import { queueDashboardGuard } from "@/middlewares/queue-dashboard";

const PASSWORD = "test-dashboard-pass-1";

const appWith = (guard: ReturnType<typeof queueDashboardGuard>) => {
	const app = new Hono();
	if (guard) app.use("/queue/*", guard);
	app.get("/queue/x", (c) => c.text("board"));
	return app;
};

const basic = (user: string, pass: string) =>
	`Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;

describe("queue dashboard guard", () => {
	it("is not mounted in production without a password", () => {
		expect(
			queueDashboardGuard({ nodeEnv: "production", user: "admin" }),
		).toBeNull();
		expect(
			queueDashboardGuard({ nodeEnv: "staging", user: "admin" }),
		).toBeNull();
	});

	it("rejects missing and wrong credentials, accepts the right ones", async () => {
		const app = appWith(
			queueDashboardGuard({
				nodeEnv: "production",
				user: "admin",
				password: PASSWORD,
			}),
		);
		expect((await app.request("/queue/x")).status).toBe(401);
		const wrong = await app.request("/queue/x", {
			headers: { Authorization: basic("admin", "nope") },
		});
		expect(wrong.status).toBe(401);
		const ok = await app.request("/queue/x", {
			headers: { Authorization: basic("admin", PASSWORD) },
		});
		expect(ok.status).toBe(200);
	});

	/* @info - F-19: with no password the dev dashboard answers only a loopback connection, and fails closed when the address is unknown. */
	const from = (remoteAddress: string | undefined) => ({
		incoming: { socket: { remoteAddress } },
	});
	const devApp = () =>
		appWith(queueDashboardGuard({ nodeEnv: "development", user: "admin" }));

	it("stays open in development without a password, for this machine only", async () => {
		for (const addr of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
			expect((await devApp().request("/queue/x", {}, from(addr))).status).toBe(
				200,
			);
		}
	});

	it("refuses another machine in development without a password", async () => {
		for (const addr of ["192.168.1.20", "10.0.0.5", "203.0.113.9"]) {
			expect((await devApp().request("/queue/x", {}, from(addr))).status).toBe(
				401,
			);
		}
	});

	it("fails closed when the connection address is unknown", async () => {
		expect((await devApp().request("/queue/x")).status).toBe(401);
		expect(
			(await devApp().request("/queue/x", {}, from(undefined))).status,
		).toBe(401);
	});

	it("rejects a short dashboard password in the env schema", () => {
		const shape = EnvSchema.shape.QUEUE_DASHBOARD_PASSWORD;
		expect(shape.safeParse("short").success).toBe(false);
		expect(shape.safeParse("").success).toBe(true);
		expect(shape.safeParse(PASSWORD).success).toBe(true);
	});
});
