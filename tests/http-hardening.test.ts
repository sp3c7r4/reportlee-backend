import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
	baselineHeaders,
	noStoreWhenAuthenticated,
	requestSizeLimit,
} from "@/middlewares/http-hardening";

/* @info - Pure middleware test: no database. The same chain server.ts mounts, in the same order. */
const app = new Hono();
app.use("*", requestSizeLimit);
app.use("*", baselineHeaders);
app.use("*", noStoreWhenAuthenticated);
app.post("/api/v1/auth/login", (c) => c.json({ ok: true }));
app.post("/api/v1/upload", (c) => c.json({ ok: true }));
app.get("/boom", () => {
	throw new Error("x");
});
app.onError((_e, c) => c.json({ error: "boom" }, 500));

const post = (path: string, bytes: number) =>
	app.request(path, {
		method: "POST",
		headers: { "Content-Type": "application/octet-stream" },
		body: "x".repeat(bytes),
	});

describe("request size limit", () => {
	it("refuses a 2 MB body on a JSON route with 413 in the envelope", async () => {
		const res = await post("/api/v1/auth/login", 2 * 1024 * 1024);
		expect(res.status).toBe(413);
		const body = await res.json();
		expect(body).toMatchObject({
			status: 413,
			success: false,
			error: { message: "That request is too large." },
		});
	});
	it("accepts a normal body", async () => {
		expect((await post("/api/v1/auth/login", 20_000)).status).toBe(200);
	});
	it("lets the legacy file route take 9 MB and refuses 11 MB", async () => {
		expect((await post("/api/v1/upload", 9 * 1024 * 1024)).status).toBe(200);
		expect((await post("/api/v1/upload", 11 * 1024 * 1024)).status).toBe(413);
	});
});

describe("baseline headers", () => {
	it("are on 200, 404 and error answers", async () => {
		for (const path of ["/api/v1/auth/login", "/missing", "/boom"]) {
			const res = await app.request(path, {
				method: path === "/api/v1/auth/login" ? "POST" : "GET",
				body: path === "/api/v1/auth/login" ? "{}" : undefined,
			});
			expect(res.headers.get("x-content-type-options")).toBe("nosniff");
			expect(res.headers.get("x-frame-options")).toBe("DENY");
			expect(res.headers.get("strict-transport-security")).toContain(
				"max-age=31536000",
			);
			expect(res.headers.get("referrer-policy")).toBe("no-referrer");
		}
	});
	it("marks an authenticated answer no-store and an anonymous one not", async () => {
		const authed = await app.request("/api/v1/auth/login", {
			method: "POST",
			headers: { Authorization: "Bearer x" },
			body: "{}",
		});
		expect(authed.headers.get("cache-control")).toBe("no-store");
		const anon = await app.request("/api/v1/auth/login", {
			method: "POST",
			body: "{}",
		});
		expect(anon.headers.get("cache-control")).toBeNull();
	});
});
