import { and, desc, eq, lte, sql } from "drizzle-orm";
import { getReader } from "@/db/postgres.db";
import {
	throwBadRequestError,
	throwNotFoundError,
} from "@/helpers/errors/throw-errors";
import { users } from "@/modules/user/user.model";
import { toPublicPost, toPublicSummary } from "./blog.dto";
import { BLOG_MESSAGES } from "./blog.message";
import { blogPosts } from "./blog.model";

/** @info - The one definition of "public": published, and not dated in the future. Scheduled posts need no worker. */
const visible = () =>
	and(
		eq(blogPosts.status, "published"),
		lte(blogPosts.publishedAt, sql`now()`),
	);

const authorOf = (r: { f: string | null; l: string | null }) =>
	r.f ? `${r.f} ${r.l ?? ""}`.trim() : null;

const decodeCursor = (cursor: string) => {
	const [iso, id] = cursor.split("|");
	const at = new Date(iso ?? "");
	if (Number.isNaN(at.getTime()) || !/^\d+$/.test(id ?? "")) {
		return throwBadRequestError("Invalid cursor.");
	}
	return { at, id: Number(id) };
};

export class BlogPublicService {
	private static instance: BlogPublicService;
	static getInstance() {
		if (!this.instance) this.instance = new BlogPublicService();
		return this.instance;
	}
	private constructor() {}

	list = async (q: { tag?: string; cursor?: string; limit?: number }) => {
		const limit = q.limit ?? 10;
		const after = q.cursor ? decodeCursor(q.cursor) : null;
		const rows = await getReader()
			.select({ post: blogPosts, f: users.firstName, l: users.lastName })
			.from(blogPosts)
			.leftJoin(users, eq(users.id, blogPosts.authorUserId))
			.where(
				and(
					visible(),
					q.tag ? sql`${blogPosts.tags} @> ARRAY[${q.tag}]::text[]` : undefined,
					after
						? sql`(${blogPosts.publishedAt}, ${blogPosts.id}) < (${after.at.toISOString()}::timestamptz, ${after.id})`
						: undefined,
				),
			)
			.orderBy(desc(blogPosts.publishedAt), desc(blogPosts.id))
			.limit(limit + 1);
		const page = rows.slice(0, limit);
		const last = page[page.length - 1]?.post;
		return {
			items: page.map((r) => toPublicSummary(r.post, authorOf(r))),
			nextCursor:
				rows.length > limit && last
					? `${(last.publishedAt as Date).toISOString()}|${last.id}`
					: null,
		};
	};

	/** @info - A draft, a scheduled post, an archived post and a missing slug all answer the same 404. */
	bySlug = async (slug: string) => {
		const [row] = await getReader()
			.select({ post: blogPosts, f: users.firstName, l: users.lastName })
			.from(blogPosts)
			.leftJoin(users, eq(users.id, blogPosts.authorUserId))
			.where(and(visible(), eq(blogPosts.slug, slug)));
		if (!row) return throwNotFoundError(BLOG_MESSAGES.NOT_FOUND);
		return toPublicPost(row.post, authorOf(row));
	};

	tags = async () => {
		const rows = await getReader().execute(sql`
			select t.tag as tag, count(*)::int as count
			from ${blogPosts}, unnest(${blogPosts.tags}) as t(tag)
			where ${blogPosts.status} = 'published' and ${blogPosts.publishedAt} <= now()
			group by t.tag order by count desc, t.tag asc`);
		return (rows.rows as { tag: string; count: number }[]).map((r) => ({
			tag: r.tag,
			count: r.count,
		}));
	};
}
