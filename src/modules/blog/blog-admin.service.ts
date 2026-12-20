import { and, desc, eq, lt } from "drizzle-orm";
import { getDb, getReader } from "@/db/postgres.db";
import { CodedConflictError } from "@/errors/CodedConflict";
import { FieldError } from "@/errors/FieldError";
import { throwNotFoundError } from "@/helpers/errors/throw-errors";
import { generateMediaKey } from "@/helpers/id-generators";
import { recordPlatformAudit } from "@/modules/platform/platform-audit.service";
import { users } from "@/modules/user/user.model";
import { StorageService } from "@/services/storage.service";
import { type AdminPost, toAdminPost } from "./blog.dto";
import { BLOG_MESSAGES } from "./blog.message";
import { type BlogPostRow, blogPosts } from "./blog.model";
import { readingMinutes, sanitizeBlogHtml, textOf } from "./blog.sanitizer";

const COVER_TYPES: Record<string, string[]> = {
	"image/png": ["png"],
	"image/jpeg": ["jpg", "jpeg"],
	"image/webp": ["webp"],
};
const COVER_MAX = 5 * 1024 * 1024;

const slugFrom = (title: string) =>
	title
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 74)
		.replace(/-+$/g, "") || "post";

type Meta = { ip?: string };

export class BlogAdminService {
	private static instance: BlogAdminService;
	static getInstance() {
		if (!this.instance) this.instance = new BlogAdminService();
		return this.instance;
	}
	private constructor() {}

	private authorName = async (id: number | null) => {
		if (!id) return null;
		const [u] = await getReader()
			.select({ f: users.firstName, l: users.lastName })
			.from(users)
			.where(eq(users.id, id));
		return u ? `${u.f} ${u.l}`.trim() : null;
	};

	private dto = async (row: BlogPostRow): Promise<AdminPost> =>
		toAdminPost(row, await this.authorName(row.authorUserId));

	private uniqueSlug = async (base: string) => {
		for (let n = 1; n < 50; n++) {
			const candidate = n === 1 ? base : `${base}-${n}`.slice(0, 80);
			const [hit] = await getDb()
				.select({ id: blogPosts.id })
				.from(blogPosts)
				.where(eq(blogPosts.slug, candidate));
			if (!hit) return candidate;
		}
		return `${base}-${Date.now()}`.slice(0, 80);
	};

	private load = async (id: number) => {
		const [row] = await getDb()
			.select()
			.from(blogPosts)
			.where(eq(blogPosts.id, id));
		if (!row) return throwNotFoundError(BLOG_MESSAGES.NOT_FOUND);
		return row;
	};

	list = async (q: { status?: string; cursor?: string; limit?: number }) => {
		const limit = q.limit ?? 20;
		const rows = await getReader()
			.select()
			.from(blogPosts)
			.where(
				and(
					q.status ? eq(blogPosts.status, q.status) : undefined,
					q.cursor ? lt(blogPosts.id, Number(q.cursor)) : undefined,
				),
			)
			.orderBy(desc(blogPosts.id))
			.limit(limit + 1);
		const page = rows.slice(0, limit);
		return {
			items: await Promise.all(page.map(this.dto)),
			nextCursor:
				rows.length > limit ? String(page[page.length - 1]?.id) : null,
		};
	};

	get = async (id: number) => this.dto(await this.load(id));

	create = async (actorId: number, title: string, meta: Meta) => {
		const slug = await this.uniqueSlug(slugFrom(title));
		const [row] = await getDb()
			.insert(blogPosts)
			.values({ title, slug, authorUserId: actorId })
			.returning();
		await recordPlatformAudit({
			action: "blog.created",
			actorUserId: actorId,
			targetType: "post",
			targetId: (row as BlogPostRow).id,
			ip: meta.ip,
		});
		return this.dto(row as BlogPostRow);
	};

	/** @info - Every write goes through here: lock the row, check the version, apply, bump the version. */
	private mutate = async (
		id: number,
		version: number,
		apply: (row: BlogPostRow) => Partial<typeof blogPosts.$inferInsert>,
	) => {
		try {
			return await getDb().transaction(async (tx) => {
				const [row] = await tx
					.select()
					.from(blogPosts)
					.where(eq(blogPosts.id, id))
					.for("update");
				if (!row) return throwNotFoundError(BLOG_MESSAGES.NOT_FOUND);
				if (row.version !== version) {
					throw new CodedConflictError(
						BLOG_MESSAGES.VERSION,
						"VERSION_CONFLICT",
					);
				}
				const [next] = await tx
					.update(blogPosts)
					.set({
						...apply(row),
						version: row.version + 1,
						updatedAt: new Date(),
					})
					.where(eq(blogPosts.id, id))
					.returning();
				return next as BlogPostRow;
			});
		} catch (e) {
			if (
				(e as { code?: string; cause?: { code?: string } })?.cause?.code ===
					"23505" ||
				(e as { code?: string }).code === "23505"
			) {
				throw new CodedConflictError(BLOG_MESSAGES.SLUG_TAKEN, "SLUG_TAKEN");
			}
			throw e;
		}
	};

	update = async (
		actorId: number,
		id: number,
		input: {
			version: number;
			title?: string;
			slug?: string;
			excerpt?: string;
			body?: string;
			tags?: string[];
			coverKey?: string | null;
			seoTitle?: string | null;
			seoDescription?: string | null;
		},
		meta: Meta,
	) => {
		/* @info - Exactly what the cover presign issues: this post's folder, one file, an image extension. No `..`, no slashes. */
		if (
			input.coverKey &&
			!new RegExp(
				`^reportlee/blog/${id}/[A-Za-z0-9_-]+\\.(png|jpg|jpeg|webp)$`,
			).test(input.coverKey)
		) {
			throw new FieldError({ coverKey: BLOG_MESSAGES.COVER_INVALID });
		}
		const row = await this.mutate(id, input.version, (current) => {
			if (
				input.slug !== undefined &&
				input.slug !== current.slug &&
				current.firstPublishedAt
			) {
				throw new CodedConflictError(BLOG_MESSAGES.SLUG_LOCKED, "SLUG_LOCKED");
			}
			const body =
				input.body === undefined ? undefined : sanitizeBlogHtml(input.body);
			return {
				...(input.title !== undefined && { title: input.title }),
				...(input.slug !== undefined && { slug: input.slug }),
				...(input.excerpt !== undefined && { excerpt: input.excerpt }),
				...(body !== undefined && {
					bodyHtml: body,
					readingMinutes: readingMinutes(body),
				}),
				...(input.tags !== undefined && { tags: [...new Set(input.tags)] }),
				...(input.coverKey !== undefined && { coverKey: input.coverKey }),
				...(input.seoTitle !== undefined && { seoTitle: input.seoTitle }),
				...(input.seoDescription !== undefined && {
					seoDescription: input.seoDescription,
				}),
			};
		});
		await recordPlatformAudit({
			action: "blog.updated",
			actorUserId: actorId,
			targetType: "post",
			targetId: id,
			ip: meta.ip,
		});
		return this.dto(row);
	};

	publish = async (
		actorId: number,
		id: number,
		input: { version: number; publishAt?: string },
		meta: Meta,
	) => {
		const now = new Date();
		const at = input.publishAt ? new Date(input.publishAt) : now;
		const when = at < now ? now : at;
		const row = await this.mutate(id, input.version, (current) => {
			const missing: Record<string, string> = {};
			if (current.title.trim().length < 3)
				missing.title = BLOG_MESSAGES.TITLE_NEEDED;
			if (!textOf(current.bodyHtml)) missing.body = BLOG_MESSAGES.BODY_NEEDED;
			if (!current.slug) missing.slug = BLOG_MESSAGES.SLUG_NEEDED;
			if (Object.keys(missing).length > 0) throw new FieldError(missing);
			return {
				status: "published",
				publishedAt: when,
				firstPublishedAt: current.firstPublishedAt ?? when,
			};
		});
		await recordPlatformAudit({
			action: when > now ? "blog.scheduled" : "blog.published",
			actorUserId: actorId,
			targetType: "post",
			targetId: id,
			ip: meta.ip,
		});
		return this.dto(row);
	};

	private setStatus = async (
		actorId: number,
		id: number,
		version: number,
		status: "draft" | "archived",
		action: string,
		meta: Meta,
	) => {
		const row = await this.mutate(id, version, () => ({ status }));
		await recordPlatformAudit({
			action: action as "blog.unpublished",
			actorUserId: actorId,
			targetType: "post",
			targetId: id,
			ip: meta.ip,
		});
		return this.dto(row);
	};

	unpublish = (actorId: number, id: number, version: number, meta: Meta) =>
		this.setStatus(actorId, id, version, "draft", "blog.unpublished", meta);

	archive = (actorId: number, id: number, version: number, meta: Meta) =>
		this.setStatus(actorId, id, version, "archived", "blog.archived", meta);

	/** @info - A signed PUT under the post's own folder. Type and size are checked before any link exists. */
	cover = async (
		id: number,
		file: { filename: string; contentType: string; size: number },
	) => {
		await this.load(id);
		const ext = (file.filename.split(".").pop() ?? "").toLowerCase();
		if (!COVER_TYPES[file.contentType]?.includes(ext)) {
			throw new FieldError({ file: BLOG_MESSAGES.COVER_TYPE });
		}
		if (file.size > COVER_MAX)
			throw new FieldError({ file: BLOG_MESSAGES.COVER_SIZE });
		const key = generateMediaKey("blog", ext, String(id));
		const signed =
			await StorageService.getInstance().generatePresignedUploadUrl({
				key,
				contentType: file.contentType,
				/* @info - Signed into the URL, so the stored object cannot be larger than the size that was checked. */
				contentLength: file.size,
			});
		return { uploadUrl: signed.url, key: signed.key };
	};
}
