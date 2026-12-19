import { sql } from "drizzle-orm";
import {
	index,
	integer,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import { users } from "@/modules/user/user.model";

/* @info - `status` is text with a CHECK (draft, published, archived). "Scheduled" is a published row with a
 * future `published_at`, so nothing has to fire at publish time (blog-cms D3). */
export const blogPosts = pgTable(
	"blog_posts",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		slug: text("slug").notNull(),
		title: text("title").notNull(),
		excerpt: text("excerpt").notNull().default(""),
		bodyHtml: text("body_html").notNull().default(""),
		tags: text("tags").array().notNull().default(sql`'{}'`),
		coverKey: text("cover_key"),
		status: text("status").notNull().default("draft"),
		publishedAt: timestamp("published_at", { withTimezone: true }),
		firstPublishedAt: timestamp("first_published_at", { withTimezone: true }),
		readingMinutes: integer("reading_minutes").notNull().default(1),
		seoTitle: text("seo_title"),
		seoDescription: text("seo_description"),
		version: integer("version").notNull().default(1),
		authorUserId: integer("author_user_id").references(() => users.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(table) => [
		uniqueIndex("blog_posts_slug_uq").on(table.slug),
		index("blog_posts_public_idx")
			.on(table.publishedAt.desc())
			.where(sql`${table.status} = 'published'`),
		index("blog_posts_tags_idx").using("gin", table.tags),
	],
);

export type BlogPostRow = typeof blogPosts.$inferSelect;
