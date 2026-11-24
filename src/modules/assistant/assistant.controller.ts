import type { Context } from "hono";
import { StatusCodes } from "http-status-codes";
import { sendSuccessResponse } from "@/helpers/response";
import { callerId } from "@/middlewares/auth/workspace-guards";
import { AssistantService } from "./assistant.service";
import type { AskBody, DraftBody } from "./assistant.schema";

/* @info - `{ log: false }` everywhere: a person's notes and their question are personal data. */
const quiet = { log: false } as const;

const validBody = <T>(c: Context): T =>
	(c.req as unknown as { valid: (target: "json") => T }).valid("json");

export class AssistantController {
	private service = AssistantService.getInstance();
	private static instance: AssistantController | undefined;

	public static getInstance(): AssistantController {
		AssistantController.instance ??= new AssistantController();
		return AssistantController.instance;
	}

	private constructor() {}

	private reply = (c: Context, result: Awaited<ReturnType<AssistantService["draft"]>>) => {
		if (!result.ok) {
			return c.json(
				{
					timestamp: new Date().toISOString(),
					status: result.status,
					success: false,
					error: { message: result.message },
				},
				result.status as 400,
			);
		}
		return sendSuccessResponse(c, result, StatusCodes.OK, quiet);
	};

	draft = async (c: Context) =>
		this.reply(c, await this.service.draft(callerId(c), validBody<DraftBody>(c)));

	/**
	 * @info - A plain text stream, not a JSON body: the chat renders it as it arrives. A refusal
	 * is still JSON with its status, so the screen can tell a 429 from an empty answer.
	 */
	stream = async (c: Context) => {
		const result = await this.service.stream(
			callerId(c),
			validBody<AskBody>(c),
		);
		if (!result.ok) {
			return c.json(
				{
					timestamp: new Date().toISOString(),
					status: result.status,
					success: false,
					error: { message: result.message },
				},
				result.status as 400,
			);
		}
		const encoder = new TextEncoder();
		const body = new ReadableStream({
			async start(controller) {
				try {
					for await (const chunk of result.text) {
						controller.enqueue(encoder.encode(chunk));
					}
				} catch {
					/* @info - A stream that dies mid-answer ends; the screen shows what arrived. */
				}
				controller.close();
			},
		});
		return new Response(body, {
			status: 200,
			headers: {
				"content-type": "text/plain; charset=utf-8",
				"cache-control": "no-store",
			},
		});
	};

	ask = async (c: Context) =>
		this.reply(
			c,
			await this.service.askQuestion(callerId(c), validBody<AskBody>(c)),
		);
}
