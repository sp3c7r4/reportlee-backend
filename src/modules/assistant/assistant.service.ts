import { createDeepSeek } from "@ai-sdk/deepseek";
import { generateText } from "ai";
import { config } from "@/config";
import { getReader } from "@/db/postgres.db";
import { CacheService } from "@/services/cache.service";
import { type Caller } from "@/modules/membership/membership.service";
import { findPeriodById } from "@/modules/schedule/schedule.repository";
import {
	htmlToText,
	sanitizeReportHtml,
} from "@/modules/report/report-sanitizer";
import { findLiveFor, listOwn } from "@/modules/report/report.repository";
import { resolveOrNotFound } from "@/modules/report/scope";
import { ASSISTANT_MESSAGES, SYSTEM_RULES } from "./assistant.message";
import type { AskBody, DraftBody } from "./assistant.schema";

const MODEL = "deepseek-chat";
const MAX_OUTPUT_TOKENS = 600;
const PER_HOUR = 20;
const WINDOW_SECONDS = 60 * 60;
/** @info - How much of the caller's own history reaches a question, in characters. */
const CONTEXT_LIMIT = 8000;
const CONTEXT_ROWS = 20;

export type AssistantFailure = { ok: false; status: number; message: string };
export type AssistantAnswer = {
	ok: true;
	text: string;
	model: string;
	sources: string[];
};

const failure = (status: number, message: string): AssistantFailure => ({
	ok: false,
	status,
	message,
});

const SECTION_BRIEF = {
	accomplishments: "What the person got done this week, in their own words.",
	challenges:
		"What got in the way this week, and what they did about it. No blame, no names.",
	plans: "What they intend to do next week. Concrete, one sentence each.",
} as const;

export class AssistantService {
	private static instance: AssistantService | undefined;

	public static getInstance(): AssistantService {
		AssistantService.instance ??= new AssistantService();
		return AssistantService.instance;
	}

	/**
	 * @info - D6. Every call spends money, so the counter is per Membership and the window is
	 * fixed. A refusal here means the provider is never reached.
	 */
	private withinBudget = async (membershipId: number): Promise<boolean> => {
		const redis = CacheService.getInstance().getRedisClient();
		const key = `assistant:rate:${membershipId}`;
		const used = await redis.incr(key);
		if (used === 1) await redis.expire(key, WINDOW_SECONDS);
		return used <= PER_HOUR;
	};

	/** @info - D4. One provider, built per call, so a changed key needs no restart. */
	private ask = async (system: string, prompt: string) => {
		const key = config.assistant.deepseekApiKey;
		if (!key) return null;
		const deepseek = createDeepSeek({ apiKey: key });
		return generateText({
			model: deepseek(MODEL),
			system,
			prompt,
			maxOutputTokens: MAX_OUTPUT_TOKENS,
			temperature: 0.3,
		});
	};

	private caller = async (userId: number, workspaceId: number) =>
		resolveOrNotFound(userId, workspaceId);

	async draft(
		userId: number,
		body: DraftBody,
	): Promise<AssistantAnswer | AssistantFailure> {
		/* @info - The caller is resolved before the key is read, so a stranger never learns
		 * whether this installation has a provider configured. */
		const workspaceId = Number(body.workspaceId);
		const caller: Caller = await this.caller(userId, workspaceId);
		if (!config.assistant.deepseekApiKey) {
			return failure(503, ASSISTANT_MESSAGES.NOT_CONFIGURED);
		}
		const period = await findPeriodById(getReader(), Number(body.periodId));
		if (!period || period.workspaceId !== caller.workspaceId) {
			return failure(404, ASSISTANT_MESSAGES.GENERIC);
		}

		const own = await findLiveFor(
			getReader(),
			period.id,
			caller.membershipId,
		);
		if (!(await this.withinBudget(caller.membershipId))) {
			return failure(429, ASSISTANT_MESSAGES.BUSY);
		}

		/* @info - D5. The prompt carries the caller's own draft and the notes they typed in this
		 * request. Nothing else in the Workspace is readable from here. */
		const existing = own
			? htmlToText(sanitizeReportHtml(own[body.section])).slice(0, 3000)
			: "";
		const prompt = [
			`Section: ${body.section}.`,
			SECTION_BRIEF[body.section],
			`Tone: ${body.tone}.`,
			`Period: ${period.label}.`,
			existing ? `What they already wrote: ${existing}` : "",
			body.notes ? `Their notes this time: ${body.notes}` : "",
			"Write two to four sentences they can edit.",
		]
			.filter(Boolean)
			.join("\n");

		try {
			const result = await this.ask(SYSTEM_RULES, prompt);
			if (!result) return failure(503, ASSISTANT_MESSAGES.NOT_CONFIGURED);
			return {
				ok: true,
				text: String(result.text ?? "").trim(),
				model: MODEL,
				sources: [],
			};
		} catch {
			return failure(503, ASSISTANT_MESSAGES.UNAVAILABLE);
		}
	}

	async askQuestion(
		userId: number,
		body: AskBody,
	): Promise<AssistantAnswer | AssistantFailure> {
		const workspaceId = Number(body.workspaceId);
		const caller: Caller = await this.caller(userId, workspaceId);
		if (!config.assistant.deepseekApiKey) {
			return failure(503, ASSISTANT_MESSAGES.NOT_CONFIGURED);
		}

		const rows = await listOwn(getReader(), caller.membershipId, {
			periodId:
				body.periodId === undefined ? undefined : Number(body.periodId),
			drafts: false,
			limit: CONTEXT_ROWS,
			offset: 0,
		});
		if (!(await this.withinBudget(caller.membershipId))) {
			return failure(429, ASSISTANT_MESSAGES.BUSY);
		}

		/* @info - D5. Only the caller's own submitted Reports are turned into text, and the total
		 * is capped so one person's history cannot become the whole request. */
		let budget = CONTEXT_LIMIT;
		const used: string[] = [];
		const context: string[] = [];
		for (const row of rows) {
			if (budget <= 0) break;
			const text = [
				`Report ${row.id} (${row.submissionStatus})`,
				`Accomplishments: ${htmlToText(sanitizeReportHtml(row.accomplishments))}`,
				`Challenges: ${htmlToText(sanitizeReportHtml(row.challenges))}`,
				`Plans: ${htmlToText(sanitizeReportHtml(row.plans))}`,
			].join("\n");
			const slice = text.slice(0, budget);
			budget -= slice.length;
			context.push(slice);
			used.push(String(row.id));
		}

		if (context.length === 0) {
			return {
				ok: true,
				text: "You have not submitted a Report in this Workspace yet, so there is nothing of yours to answer from.",
				model: MODEL,
				sources: [],
			};
		}

		const prompt = [
			`Question: ${body.question}`,
			"Answer only from these Reports of theirs. If the answer is not there, say so.",
			context.join("\n\n"),
		].join("\n\n");

		try {
			const result = await this.ask(SYSTEM_RULES, prompt);
			if (!result) return failure(503, ASSISTANT_MESSAGES.NOT_CONFIGURED);
			return {
				ok: true,
				text: String(result.text ?? "").trim(),
				model: MODEL,
				sources: used,
			};
		} catch {
			return failure(503, ASSISTANT_MESSAGES.UNAVAILABLE);
		}
	}
}
