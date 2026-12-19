/** Blog: operator management, sanitising, versions, slugs, covers and the public read API. */
import "./helpers/auth";
import { sql } from "drizzle-orm";
import type { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/postgres.db";
import { CacheService } from "@/services/cache.service";
import { StorageService } from "@/services/storage.service";
import { buildApp, call } from "./helpers/app";
import { sessionFor } from "./helpers/auth";
import { resetTestDb, setupTestDb } from "./helpers/db";
import { createUser } from "./helpers/factories";

const q = async (text: string) =>
	(await getDb().execute(sql.raw(text))).rows as Record<string, any>[];
const BODY =
	"<p>Reportlee now lets every team attach files to a weekly report.</p>";

describe("blog", () => {
	let app: Hono;
	let op: { Authorization: string };
	const adm = (method: string, path: string, body?: unknown, headers = op) =>
		call(app, method, `/admin/blog${path}`, { headers, body });
	const pub = (path: string) => call(app, "GET", `/blog${path}`);
	/** @info - A saved, published post. */
	const published = async (
		title: string,
		extra: Record<string, unknown> = {},
	) => {
		const made = await adm("POST", "/posts", { title });
		const saved = await adm("PATCH", `/posts/${made.data.id}`, {
			version: made.data.version,
			body: BODY,
			excerpt: "A short summary.",
			...extra,
		});
		expect(saved.status).toBe(200);
		const done = await adm("POST", `/posts/${made.data.id}/publish`, {
			version: saved.data.version,
		});
		expect(done.status).toBe(200);
		return done.data;
	};

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});
	beforeEach(async () => {
		await resetTestDb();
		await q("delete from blog_posts");
		const user = await createUser({ platformAdmin: true });
		op = await sessionFor(user.id);
		await CacheService.getInstance().set(
			`admin:sess:${user.id}`,
			{ signedInAt: Date.now() },
			1800,
		);
		vi.restoreAllMocks();
	});

	it("keeps drafts private and answers every hidden state with the same 404 (AC1)", async () => {
		const made = await adm("POST", "/posts", { title: "My first draft" });
		expect(made.status).toBe(201);
		expect(made.data.status).toBe("draft");
		const hidden = await pub(`/posts/${made.data.slug}`);
		const missing = await pub("/posts/does-not-exist");
		expect(hidden.status).toBe(404);
		expect(hidden.json).toEqual({
			...missing.json,
			timestamp: hidden.json.timestamp,
		});
		expect((await pub("/posts")).data.items).toHaveLength(0);
	});

	it("refuses a Workspace person on every admin route (AC3)", async () => {
		const member = await createUser();
		const headers = await sessionFor(member.id);
		expect((await adm("GET", "/posts", undefined, headers)).status).toBe(403);
		expect(
			(await adm("POST", "/posts", { title: "Nope nope" }, headers)).status,
		).toBe(403);
		expect((await q("select 1 from blog_posts")).length).toBe(0);
	});

	it("will not publish without a body, and says which field (publish basics)", async () => {
		const made = await adm("POST", "/posts", { title: "Empty one" });
		const res = await adm("POST", `/posts/${made.data.id}/publish`, {
			version: made.data.version,
		});
		expect(res.status).toBe(400);
		expect(JSON.stringify(res.json)).toContain("body");
		expect((await adm("GET", `/posts/${made.data.id}`)).data.status).toBe(
			"draft",
		);
	});

	it("publishes, and the public shape is exactly the documented fields (AC7)", async () => {
		const post = await published("Release notes for December", {
			tags: ["Releases", "product"],
		});
		const list = await pub("/posts");
		expect(Object.keys(list.data.items[0]).sort()).toEqual(
			[
				"authorName",
				"coverUrl",
				"excerpt",
				"publishedAt",
				"readingMinutes",
				"slug",
				"tags",
				"title",
			].sort(),
		);
		const one = await pub(`/posts/${post.slug}`);
		expect(Object.keys(one.data).sort()).toEqual(
			[
				"authorName",
				"bodyHtml",
				"coverUrl",
				"excerpt",
				"publishedAt",
				"readingMinutes",
				"seoDescription",
				"seoTitle",
				"slug",
				"tags",
				"title",
			].sort(),
		);
		expect(JSON.stringify(one.data)).not.toMatch(
			/"id"|"status"|"version"|@example\.com/,
		);
		const res = await app.request(`/api/v1/blog/posts/${post.slug}`);
		expect(res.headers.get("cache-control")).toContain("max-age=60");
	});

	it("shows a scheduled post only once its time has come, with no job (AC2)", async () => {
		const made = await adm("POST", "/posts", { title: "Tomorrow morning" });
		const saved = await adm("PATCH", `/posts/${made.data.id}`, {
			version: made.data.version,
			body: BODY,
		});
		const future = new Date(Date.now() + 86_400_000).toISOString();
		const sched = await adm("POST", `/posts/${made.data.id}/publish`, {
			version: saved.data.version,
			publishAt: future,
		});
		expect(sched.status).toBe(200);
		expect((await pub(`/posts/${made.data.slug}`)).status).toBe(404);
		await q(
			`update blog_posts set published_at = now() - interval '1 minute' where id = ${made.data.id}`,
		);
		expect((await pub(`/posts/${made.data.slug}`)).status).toBe(200);
		expect(
			(await q("select action from platform_audit_logs")).map((r) => r.action),
		).toContain("blog.scheduled");
	});

	it("rejects a taken slug, and locks the slug after first publish (AC5)", async () => {
		const a = await published("First post here");
		const b = await adm("POST", "/posts", { title: "Second post here" });
		const dup = await adm("PATCH", `/posts/${b.data.id}`, {
			version: b.data.version,
			slug: a.slug,
		});
		expect(dup.status).toBe(409);
		expect(JSON.stringify(dup.json)).toContain("taken");
		const fresh = await adm("GET", `/posts/${a.id}`);
		const locked = await adm("PATCH", `/posts/${a.id}`, {
			version: fresh.data.version,
			slug: "a-new-address",
		});
		expect(locked.status).toBe(409);
		expect(JSON.stringify(locked.json)).toContain("cannot change");
	});

	it("refuses a stale version and keeps the other operator's text (AC6)", async () => {
		const made = await adm("POST", "/posts", { title: "Shared draft" });
		const first = await adm("PATCH", `/posts/${made.data.id}`, {
			version: made.data.version,
			excerpt: "From operator B",
		});
		expect(first.status).toBe(200);
		const stale = await adm("PATCH", `/posts/${made.data.id}`, {
			version: made.data.version,
			excerpt: "From operator A",
		});
		expect(stale.status).toBe(409);
		expect((await adm("GET", `/posts/${made.data.id}`)).data.excerpt).toBe(
			"From operator B",
		);
	});

	it("stores a sanitised body and refuses an over-long one (AC4)", async () => {
		const made = await adm("POST", "/posts", { title: "Hostile body" });
		const hostile =
			'<p onclick="x()">Hi</p><script>alert(1)</script><a href="javascript:alert(1)">bad</a><iframe src="https://evil.test"></iframe><form><input></form><a href="https://ok.test">ok</a><img src="https://evil.test/t.png" onerror="x()">';
		const res = await adm("PATCH", `/posts/${made.data.id}`, {
			version: made.data.version,
			body: hostile,
		});
		expect(res.status).toBe(200);
		const html: string = res.data.bodyHtml;
		expect(html).not.toMatch(
			/script|onclick|onerror|javascript:|iframe|<form|<input|evil\.test/i,
		);
		expect(html).toContain('rel="noopener noreferrer"');
		expect(html).toContain("https://ok.test");
		const long = await adm("PATCH", `/posts/${made.data.id}`, {
			version: res.data.version,
			body: "a".repeat(200_001),
		});
		expect(long.status).toBe(400);
	});

	it("signs a cover only for a PNG, JPEG or WebP of 5 MB or less, under the post's folder (AC9)", async () => {
		vi.spyOn(
			StorageService.getInstance(),
			"generatePresignedUploadUrl",
		).mockImplementation((async (a: { key: string }) => ({
			url: "https://bucket.test/put",
			key: a.key,
			bucket: "b",
		})) as never);
		const made = await adm("POST", "/posts", { title: "With a cover" });
		const bad = await adm("POST", `/posts/${made.data.id}/cover`, {
			filename: "a.svg",
			contentType: "image/svg+xml",
			size: 10,
		});
		const big = await adm("POST", `/posts/${made.data.id}/cover`, {
			filename: "a.png",
			contentType: "image/png",
			size: 6 * 1024 * 1024,
		});
		expect([bad.status, big.status]).toEqual([400, 400]);
		const ok = await adm("POST", `/posts/${made.data.id}/cover`, {
			filename: "a.webp",
			contentType: "image/webp",
			size: 1000,
		});
		expect(ok.status).toBe(200);
		expect(ok.data.key).toContain(`reportlee/blog/${made.data.id}/`);
		const attach = await adm("PATCH", `/posts/${made.data.id}`, {
			version: made.data.version,
			coverKey: ok.data.key,
		});
		expect(attach.status).toBe(200);
		const foreign = await adm("PATCH", `/posts/${made.data.id}`, {
			version: attach.data.version,
			coverKey: "reportlee/blog/999/x.png",
		});
		expect(foreign.status).toBe(400);
	});

	it("unpublish and archive hide a post and every action is audited (AC8, AC10)", async () => {
		const a = await published("Going away soon");
		let cur = (await adm("GET", `/posts/${a.id}`)).data;
		const down = await adm("POST", `/posts/${a.id}/unpublish`, {
			version: cur.version,
		});
		expect(down.status).toBe(200);
		expect((await pub(`/posts/${a.slug}`)).status).toBe(404);
		cur = down.data;
		const arch = await adm("POST", `/posts/${a.id}/archive`, {
			version: cur.version,
		});
		expect(arch.data.status).toBe("archived");
		expect((await pub("/posts")).data.items).toHaveLength(0);
		const actions = (await q("select action from platform_audit_logs")).map(
			(r) => r.action,
		);
		for (const x of [
			"blog.created",
			"blog.updated",
			"blog.published",
			"blog.unpublished",
			"blog.archived",
		]) {
			expect(actions).toContain(x);
		}
	});

	it("lists tags with published posts only, and filters by tag", async () => {
		await published("Tagged public post", { tags: ["news"] });
		const draft = await adm("POST", "/posts", { title: "Tagged draft post" });
		await adm("PATCH", `/posts/${draft.data.id}`, {
			version: draft.data.version,
			tags: ["secret"],
		});
		expect((await pub("/tags")).data).toEqual([{ tag: "news", count: 1 }]);
		expect((await pub("/posts?tag=news")).data.items).toHaveLength(1);
		expect((await pub("/posts?tag=secret")).data.items).toHaveLength(0);
	});

	it("pages by cursor without repeating or skipping a post", async () => {
		for (const n of [1, 2, 3]) await published(`Paged post number ${n}`);
		const one = await pub("/posts?limit=2");
		expect(one.data.items).toHaveLength(2);
		const two = await pub(
			`/posts?limit=2&cursor=${encodeURIComponent(one.data.nextCursor)}`,
		);
		expect(two.data.items).toHaveLength(1);
		expect(two.data.nextCursor).toBeNull();
		const slugs = [...one.data.items, ...two.data.items].map(
			(p: any) => p.slug,
		);
		expect(new Set(slugs).size).toBe(3);
	});

	it("limits public reads to 120 a minute per address (AC12)", async () => {
		let last = 0;
		for (let i = 0; i < 130 && last !== 429; i++)
			last = (await pub("/tags")).status;
		expect(last).toBe(429);
	});
});
