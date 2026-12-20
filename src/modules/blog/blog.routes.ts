import { type Context, Hono } from "hono";
import { CodedRateLimitError } from "@/errors/CodedRateLimit";
import { metadataGrabber } from "@/middlewares";
import { ZodEngine } from "@/services";
import { CacheService } from "@/services/cache.service";
import { BlogController } from "./blog.controller";
import { BLOG_MESSAGES } from "./blog.message";
import {
	adminListQuerySchema,
	coverSchema,
	createPostSchema,
	idParamSchema,
	publicListQuerySchema,
	publishSchema,
	slugParamSchema,
	updatePostSchema,
	versionSchema,
} from "./blog.schema";

const controller = BlogController.getInstance();
const zod = ZodEngine.getInstance();
const quiet = { log: false } as const;

/**
 * @info - Public, read only, no sign-in (blog-cms D7). Per-IP limit of 120 reads a minute, and a cache
 * header so a CDN or browser can absorb repeats. Nothing here writes to the database.
 */
export const blogRouter = new Hono({ strict: true });
export const PUBLIC_LIMIT = 120;

/* @info - Without this every visitor has no address and shares one bucket, so 120 reads a minute from anyone would lock everyone out. */
blogRouter.use("*", metadataGrabber);

blogRouter.use("*", async (c, next) => {
	const ip =
		((c as Context).get("clientMetadata") as { ipAddress?: string } | undefined)
			?.ipAddress || "unknown";
	const minute = Math.floor(Date.now() / 60000);
	const used = await CacheService.getInstance().incrBy(
		`blog:rl:${ip}:${minute}`,
		1,
		70,
	);
	if (used > PUBLIC_LIMIT) {
		throw new CodedRateLimitError(
			BLOG_MESSAGES.RATE_LIMITED,
			"BLOG_RATE_LIMITED",
			60,
		);
	}
	await next();
	/* @info - Only a good answer may be cached. A 404 or an error must not stick in a shared cache. */
	if (c.res.status === 200)
		c.header("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
});
blogRouter.get(
	"/posts",
	zod.validate.query(publicListQuerySchema),
	controller.publicList,
);
blogRouter.get(
	"/posts/:slug",
	zod.validate.params(slugParamSchema),
	controller.publicOne,
);
blogRouter.get("/tags", controller.publicTags);

/** @info - Mounted inside the platform router at /admin/blog, so the operator guard already ran. */
export const adminBlogRouter = new Hono({ strict: true });
adminBlogRouter.get(
	"/posts",
	zod.validate.query(adminListQuerySchema),
	controller.adminList,
);
adminBlogRouter.post(
	"/posts",
	zod.validate.body(createPostSchema, quiet),
	controller.adminCreate,
);
adminBlogRouter.get(
	"/posts/:id",
	zod.validate.params(idParamSchema),
	controller.adminGet,
);
adminBlogRouter.patch(
	"/posts/:id",
	zod.validate.params(idParamSchema),
	zod.validate.body(updatePostSchema, quiet),
	controller.adminUpdate,
);
adminBlogRouter.post(
	"/posts/:id/publish",
	zod.validate.params(idParamSchema),
	zod.validate.body(publishSchema, quiet),
	controller.adminPublish,
);
adminBlogRouter.post(
	"/posts/:id/unpublish",
	zod.validate.params(idParamSchema),
	zod.validate.body(versionSchema, quiet),
	controller.adminUnpublish,
);
adminBlogRouter.post(
	"/posts/:id/archive",
	zod.validate.params(idParamSchema),
	zod.validate.body(versionSchema, quiet),
	controller.adminArchive,
);
adminBlogRouter.post(
	"/posts/:id/cover",
	zod.validate.params(idParamSchema),
	zod.validate.body(coverSchema, quiet),
	controller.adminCover,
);
