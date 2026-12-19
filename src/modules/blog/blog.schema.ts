import { z } from "zod";
import { MAX_BODY } from "./blog.sanitizer";

export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const slug = z
	.string()
	.min(3, "Use 3 to 80 characters.")
	.max(80, "Use 3 to 80 characters.")
	.regex(SLUG, "Use lowercase letters, numbers and hyphens.");

export const createPostSchema = z.object({
	title: z
		.string("Add a title.")
		.trim()
		.min(3, "Use 3 to 140 characters.")
		.max(140, "Use 3 to 140 characters."),
});

export const updatePostSchema = z.object({
	version: z.number().int().min(1),
	title: z
		.string()
		.trim()
		.min(3, "Use 3 to 140 characters.")
		.max(140, "Use 3 to 140 characters.")
		.optional(),
	slug: slug.optional(),
	excerpt: z.string().max(300, "Use 300 characters or fewer.").optional(),
	body: z.string().max(MAX_BODY, "This post is too long.").optional(),
	tags: z
		.array(z.string().trim().toLowerCase().min(2).max(30))
		.max(5, "Use 5 tags or fewer.")
		.optional(),
	coverKey: z.string().max(300).nullable().optional(),
	seoTitle: z
		.string()
		.max(70, "Use 70 characters or fewer.")
		.nullable()
		.optional(),
	seoDescription: z
		.string()
		.max(160, "Use 160 characters or fewer.")
		.nullable()
		.optional(),
});

export const versionSchema = z.object({ version: z.number().int().min(1) });

export const publishSchema = z.object({
	version: z.number().int().min(1),
	publishAt: z.iso.datetime().optional(),
});

export const coverSchema = z.object({
	filename: z.string().min(1).max(255),
	contentType: z.string().min(1).max(100),
	size: z.number().int().min(0),
});

export const idParamSchema = z.object({ id: z.string().regex(/^\d+$/) });
export const slugParamSchema = z.object({ slug: z.string().min(1).max(120) });

export const adminListQuerySchema = z.object({
	status: z.enum(["draft", "published", "archived"]).optional(),
	cursor: z.string().regex(/^\d+$/).optional(),
	limit: z.coerce.number().int().min(1).max(50).optional(),
});

export const publicListQuerySchema = z.object({
	tag: z.string().trim().toLowerCase().max(30).optional(),
	cursor: z.string().max(80).optional(),
	limit: z.coerce.number().int().min(1).max(20).optional(),
});
