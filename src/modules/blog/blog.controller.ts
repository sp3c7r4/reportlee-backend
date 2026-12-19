import type { Context } from "hono";
import { StatusCodes } from "http-status-codes";
import { sendSuccessResponse } from "@/helpers/response";
import { validatedBody } from "@/helpers/validated";
import { BlogAdminService } from "./blog-admin.service";
import { BlogPublicService } from "./blog-public.service";

const quiet = { log: false } as const;
const meta = (c: Context) => ({
	ip: (c.get("clientMetadata") as { ipAddress?: string } | undefined)
		?.ipAddress,
});
const query = <T>(c: Context): T =>
	(c.req as unknown as { valid: (t: "query") => T }).valid("query");

export class BlogController {
	private static instance: BlogController;
	static getInstance() {
		if (!this.instance) this.instance = new BlogController();
		return this.instance;
	}
	private readonly admin = BlogAdminService.getInstance();
	private readonly pub = BlogPublicService.getInstance();
	private constructor() {}

	private actor = (c: Context) => Number(c.get("operatorId"));
	private id = (c: Context) => Number(c.req.param("id"));

	adminList = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.admin.list(query(c)),
			StatusCodes.OK,
			quiet,
		);
	adminGet = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.admin.get(this.id(c)),
			StatusCodes.OK,
			quiet,
		);
	adminCreate = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.admin.create(
				this.actor(c),
				validatedBody<{ title: string }>(c).title,
				meta(c),
			),
			StatusCodes.CREATED,
			quiet,
		);
	adminUpdate = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.admin.update(
				this.actor(c),
				this.id(c),
				validatedBody(c),
				meta(c),
			),
			StatusCodes.OK,
			quiet,
		);
	adminPublish = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.admin.publish(
				this.actor(c),
				this.id(c),
				validatedBody(c),
				meta(c),
			),
			StatusCodes.OK,
			quiet,
		);
	adminUnpublish = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.admin.unpublish(
				this.actor(c),
				this.id(c),
				validatedBody<{ version: number }>(c).version,
				meta(c),
			),
			StatusCodes.OK,
			quiet,
		);
	adminArchive = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.admin.archive(
				this.actor(c),
				this.id(c),
				validatedBody<{ version: number }>(c).version,
				meta(c),
			),
			StatusCodes.OK,
			quiet,
		);
	adminCover = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.admin.cover(this.id(c), validatedBody(c)),
			StatusCodes.OK,
			quiet,
		);

	publicList = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.pub.list(query(c)),
			StatusCodes.OK,
			quiet,
		);
	publicOne = async (c: Context) =>
		sendSuccessResponse(
			c,
			await this.pub.bySlug(c.req.param("slug") as string),
			StatusCodes.OK,
			quiet,
		);
	publicTags = async (c: Context) =>
		sendSuccessResponse(c, await this.pub.tags(), StatusCodes.OK, quiet);
}
