import { generateText, streamText } from "ai";
import { eq } from "drizzle-orm";
import { config } from "@/config";
import { getReader } from "@/db/postgres.db";
import { listRoster } from "@/modules/membership/membership.repository";
import type { Caller } from "@/modules/membership/membership.service";
import {
	findLiveFor,
	listForReview,
	listOwn,
} from "@/modules/report/report.repository";
import {
	htmlToText,
	sanitizeReportHtml,
} from "@/modules/report/report-sanitizer";
import { resolveOrNotFound } from "@/modules/report/scope";
import { findPeriodById } from "@/modules/schedule/schedule.repository";
import { workspaces } from "@/modules/workspace/workspace.model";
import { CacheService } from "@/services/cache.service";
import { logger } from "@/utils";
import { AiProviderService } from "./ai-provider.service";
import { ASSISTANT_MESSAGES, SYSTEM_RULES } from "./assistant.message";
import type { AskBody, DraftBody } from "./assistant.schema";

/** @info - A slow provider is cut here, and a failure is never retried (cloudflare-ai-provider AC4, AC7). */
const CALL_TIMEOUT_MS = 30_000;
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

	/** @info - D4. The provider comes from AiProviderService, built per call, so a changed key needs no restart. */
	private ask = async (system: string, prompt: string) => {
		const picked = AiProviderService.getInstance().model();
		if (!picked) return null;
		const result = await generateText({
			model: picked.model,
			system,
			prompt,
			maxOutputTokens: MAX_OUTPUT_TOKENS,
			temperature: 0.3,
			maxRetries: 0,
			abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS),
		});
		return { text: result.text, label: picked.label };
	};

	/**
	 * @info - The plan and AI switch are a server rule, not a disabled input. A Workspace below
	 * Team, or one with AI off, spends nothing: the check happens before the provider is built.
	 */
	private entitled = async (workspaceId: number): Promise<boolean> => {
		const [row] = await getReader()
			.select({ plan: workspaces.plan, ai: workspaces.aiFeatures })
			.from(workspaces)
			.where(eq(workspaces.id, workspaceId))
			.limit(1);
		if (!row) return false;
		return row.ai && (row.plan === "team" || row.plan === "enterprise");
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
		if (!(await this.entitled(caller.workspaceId))) {
			return failure(403, ASSISTANT_MESSAGES.PLAN);
		}
		if (!AiProviderService.getInstance().isConfigured()) {
			return failure(503, ASSISTANT_MESSAGES.NOT_CONFIGURED);
		}
		const period = await findPeriodById(getReader(), Number(body.periodId));
		if (!period || period.workspaceId !== caller.workspaceId) {
			return failure(404, ASSISTANT_MESSAGES.GENERIC);
		}

		const own = await findLiveFor(getReader(), period.id, caller.membershipId);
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
				model: result.label,
				sources: [],
			};
		} catch (error) {
			/* @info - Status and name only: a prompt, a key or an account id never reaches a log. */
			logger.warn(
				`[Assistant] provider call failed: ${(error as { name?: string }).name ?? "Error"} ${(error as { statusCode?: number }).statusCode ?? ""}`.trim(),
			);
			return failure(503, ASSISTANT_MESSAGES.UNAVAILABLE);
		}
	}

	/**
	 * @info - What the caller may already read on Review, written out as plain lines. Counts and
	 * names only: no Report body of another person is ever sent to the model.
	 */
	private workspaceContext = async (
		caller: Caller,
		periodId?: string,
	): Promise<string> => {
		const db = getReader();
		const rows = await listForReview(db, caller.workspaceId, {
			spaceId: caller.role === "head" ? (caller.spaceId ?? 0) : null,
			periodId: periodId === undefined ? undefined : Number(periodId),
			limit: 100,
			offset: 0,
		});
		const roster = await listRoster(db, caller.workspaceId, false);
		const submitted = new Set(
			rows.map((row) => String(row.authorMembershipId)),
		);
		const names = (ids: string[]) => ids.join(", ");

		const submittedNames = rows.map((row) => {
			const space = row.spaceName ? ` (${row.spaceName})` : "";
			return `${row.firstName} ${row.lastName}${space}: ${row.report.reviewStatus}, submitted ${row.report.submissionStatus}`;
		});

		const expected = roster.filter(
			(member) => member.membership.role !== "admin",
		);
		const missing = expected
			.filter((member) => !submitted.has(String(member.membership.id)))
			.filter(
				(member) =>
					caller.role !== "head" ||
					member.membership.spaceId === caller.spaceId,
			)
			.map((member) => `${member.firstName} ${member.lastName}`);

		return [
			`Submitted this period: ${submittedNames.length === 0 ? "nobody" : submittedNames.join("; ")}.`,
			`Expected to report: ${expected.length}. Submitted: ${submittedNames.length}.`,
			`Not submitted: ${missing.length === 0 ? "nobody" : names(missing)}.`,
		].join("\n");
	};

	/**
	 * @info - The streaming answer the chat screen uses. Same guards, same scoped context as
	 * `askQuestion`; the difference is the transport, so the person watches the sentence arrive.
	 */
	stream = async (
		userId: number,
		body: AskBody,
	): Promise<{ ok: true; text: AsyncIterable<string> } | AssistantFailure> => {
		const workspaceId = Number(body.workspaceId);
		const caller: Caller = await this.caller(userId, workspaceId);
		if (!(await this.entitled(caller.workspaceId))) {
			return failure(403, ASSISTANT_MESSAGES.PLAN);
		}
		if (!AiProviderService.getInstance().isConfigured()) {
			return failure(503, ASSISTANT_MESSAGES.NOT_CONFIGURED);
		}
		if (!(await this.withinBudget(caller.membershipId))) {
			return failure(429, ASSISTANT_MESSAGES.BUSY);
		}

		const own = await listOwn(getReader(), caller.membershipId, {
			periodId: body.periodId === undefined ? undefined : Number(body.periodId),
			drafts: false,
			limit: 10,
			offset: 0,
		});
		const mine = own
			.map((row) =>
				[
					`Report ${row.id} (${row.submissionStatus})`,
					`Accomplishments: ${htmlToText(sanitizeReportHtml(row.accomplishments))}`,
					`Challenges: ${htmlToText(sanitizeReportHtml(row.challenges))}`,
					`Plans: ${htmlToText(sanitizeReportHtml(row.plans))}`,
				].join("\n"),
			)
			.join("\n\n")
			.slice(0, CONTEXT_LIMIT);
		const workspace =
			caller.role === "staff"
				? ""
				: await this.workspaceContext(caller, body.periodId);

		const prompt = [
			`Question: ${body.question}`,
			workspace
				? `What this person may review:
${workspace}`
				: "",
			mine ? `Their own Reports:\n${mine}` : "",
			"Answer only from the material above, in two or three sentences.",
		]
			.filter(Boolean)
			.join("\n\n");

		const picked = AiProviderService.getInstance().model();
		if (!picked) return failure(503, ASSISTANT_MESSAGES.NOT_CONFIGURED);
		const result = streamText({
			model: picked.model,
			system: SYSTEM_RULES,
			prompt,
			maxOutputTokens: MAX_OUTPUT_TOKENS,
			temperature: 0.3,
			maxRetries: 0,
			abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS),
			/* @info - The SDK's default prints the error, whose request body holds report text. Name only. */
			onError: ({ error }) =>
				logger.warn(
					`Assistant stream failed: ${(error as { name?: string }).name ?? "Error"}`,
				),
		});
		return { ok: true, text: result.textStream };
	};

	async askQuestion(
		userId: number,
		body: AskBody,
	): Promise<AssistantAnswer | AssistantFailure> {
		const workspaceId = Number(body.workspaceId);
		const caller: Caller = await this.caller(userId, workspaceId);
		if (!(await this.entitled(caller.workspaceId))) {
			return failure(403, ASSISTANT_MESSAGES.PLAN);
		}
		if (!AiProviderService.getInstance().isConfigured()) {
			return failure(503, ASSISTANT_MESSAGES.NOT_CONFIGURED);
		}

		const rows = await listOwn(getReader(), caller.membershipId, {
			periodId: body.periodId === undefined ? undefined : Number(body.periodId),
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

		/* @info - A reviewer asks Workspace questions (who has not submitted, what is the
		 * on-time rate). Those rows are already on their Review screen, summarised here with the
		 * same role rule, so the answer never goes beyond what the screen would show. */
		const workspace =
			caller.role === "staff"
				? ""
				: await this.workspaceContext(caller, body.periodId);

		if (context.length === 0 && workspace === "") {
			return {
				ok: true,
				text: "You have not submitted a Report in this Workspace yet, and you do not review anyone else's. Ask me to help you write one.",
				model: AiProviderService.getInstance().modelName(),
				sources: [],
			};
		}

		const prompt = [
			`Question: ${body.question}`,
			workspace ? `What this person may review:\n${workspace}` : "",
			context.length ? `Their own Reports:\n${context.join("\n\n")}` : "",
			"Answer only from the material above. If the answer is not there, say so in one sentence.",
		]
			.filter(Boolean)
			.join("\n\n");

		try {
			const result = await this.ask(SYSTEM_RULES, prompt);
			if (!result) return failure(503, ASSISTANT_MESSAGES.NOT_CONFIGURED);
			return {
				ok: true,
				text: String(result.text ?? "").trim(),
				model: result.label,
				sources: used,
			};
		} catch (error) {
			/* @info - Status and name only: a prompt, a key or an account id never reaches a log. */
			logger.warn(
				`[Assistant] provider call failed: ${(error as { name?: string }).name ?? "Error"} ${(error as { statusCode?: number }).statusCode ?? ""}`.trim(),
			);
			return failure(503, ASSISTANT_MESSAGES.UNAVAILABLE);
		}
	}
}
