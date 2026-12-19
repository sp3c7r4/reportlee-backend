import { config } from "@/config";
import type { BlogPostRow } from "./blog.model";

const coverUrl = (key: string | null) =>
	key ? `${config.cdn.url}${key}` : null;

/** @info - Everything the operator screens need. Never sent to the public. */
export const toAdminPost = (r: BlogPostRow, authorName: string | null) => ({
	id: String(r.id),
	slug: r.slug,
	title: r.title,
	excerpt: r.excerpt,
	bodyHtml: r.bodyHtml,
	tags: r.tags,
	coverKey: r.coverKey,
	coverUrl: coverUrl(r.coverKey),
	status: r.status,
	publishedAt: r.publishedAt?.toISOString() ?? null,
	slugLocked: r.firstPublishedAt !== null,
	version: r.version,
	authorName,
	seoTitle: r.seoTitle,
	seoDescription: r.seoDescription,
	createdAt: r.createdAt.toISOString(),
	updatedAt: r.updatedAt.toISOString(),
});
export type AdminPost = ReturnType<typeof toAdminPost>;

/** @info - Exactly these fields reach a visitor: no id, status, version, key or email (public-blog). */
export const toPublicSummary = (r: BlogPostRow, authorName: string | null) => ({
	slug: r.slug,
	title: r.title,
	excerpt: r.excerpt,
	coverUrl: coverUrl(r.coverKey),
	tags: r.tags,
	publishedAt: (r.publishedAt as Date).toISOString(),
	readingMinutes: r.readingMinutes,
	authorName,
});

export const toPublicPost = (r: BlogPostRow, authorName: string | null) => ({
	...toPublicSummary(r, authorName),
	bodyHtml: r.bodyHtml,
	seoTitle: r.seoTitle,
	seoDescription: r.seoDescription,
});
