/**
 * AI provider seam (cloudflare-ai-provider): one place picks the model, the gates run first, a missing
 * credential means "not configured" and never the other provider, a failure is not retried, and a prompt or
 * a credential never reaches a log. The network is replaced by the AI SDK's mock model.
 */
import "./helpers/auth";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { config } from "@/config";
import { getDb } from "@/db/postgres.db";
import { AiProviderService } from "@/modules/assistant/ai-provider.service";
import { workspaces } from "@/modules/workspace/workspace.model";
import { CacheService } from "@/services/cache.service";
import { logger } from "@/utils";
import { buildApp, call } from "./helpers/app";
import { sessionFor } from "./helpers/auth";
import { resetTestDb, setupTestDb } from "./helpers/db";
import { createPeriod, createTeam } from "./helpers/factories";

const created = vi.hoisted(() => ({
	cloudflare: [] as unknown[],
	deepseek: [] as unknown[],
	mock: null as unknown,
}));

vi.mock("agents/models/ai-sdk", () => ({
	createAI: (options: unknown) => {
		created.cloudflare.push(options);
		return () => created.mock;
	},
}));
vi.mock("@ai-sdk/deepseek", () => ({
	createDeepSeek: (options: unknown) => {
		created.deepseek.push(options);
		return () => created.mock;
	},
}));

const FAKE_ACCOUNT = "acct-test-1234";
const FAKE_TOKEN = "token-test-5678";
const textModel = (text: string) =>
	new MockLanguageModelV4({
		doGenerate: async () => ({
			content: [{ type: "text", text }],
			finishReason: { unified: "stop", raw: "stop" },
			usage: {
				inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
				outputTokens: { total: 1, text: 1, reasoning: 0 },
			},
			warnings: [],
		}),
	});

describe("ai provider", () => {
	const ai = config.assistant as unknown as {
		provider: string;
		deepseekApiKey: string;
		cloudflare: { accountId: string; apiToken: string; model: string };
	};
	const original = { ...ai, cloudflare: { ...ai.cloudflare } };
	let app: Hono;
	let team: Awaited<ReturnType<typeof createTeam>>;
	let periodId: number;

	const draft = async (notes = "closed five tickets for the Lagos site") =>
		call(app, "POST", "/assistant/draft", {
			headers: await sessionFor(team.staffUser.id),
			body: {
				workspaceId: String(team.workspace.id),
				periodId: String(periodId),
				section: "accomplishments",
				notes,
			},
		});

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});
	beforeEach(async () => {
		await resetTestDb();
		team = await createTeam();
		await getDb()
			.update(workspaces)
			.set({ plan: "team", aiFeatures: true })
			.where(eq(workspaces.id, team.workspace.id));
		periodId = (
			await createPeriod(
				team.workspace.id,
				"2026-10-26T00:00:00.000Z",
				"2026-11-01T23:59:59.000Z",
				"2026-11-02T17:00:00.000Z",
				"Week of 26 October",
			)
		).id;
		/* @info - The shared cache fake has no raw Redis client, which the hourly budget uses. */
		const counts = new Map<string, number>();
		(
			CacheService.getInstance() as unknown as { getRedisClient: () => unknown }
		).getRedisClient = () =>
			({
				incr: async (key: string) => {
					counts.set(key, (counts.get(key) ?? 0) + 1);
					return counts.get(key) as number;
				},
				expire: async () => 1,
			}) as never;
		created.cloudflare.length = 0;
		created.deepseek.length = 0;
		created.mock = textModel("Closed five tickets.");
	});
	afterEach(() => {
		Object.assign(ai, original, { cloudflare: { ...original.cloudflare } });
		vi.restoreAllMocks();
	});

	const useCloudflare = (token = FAKE_TOKEN) => {
		ai.provider = "cloudflare";
		ai.cloudflare = {
			accountId: FAKE_ACCOUNT,
			apiToken: token,
			model: "@cf/meta/test-model",
		};
	};

	it("keeps DeepSeek as the default and builds nothing without its key (AC1)", () => {
		expect(original.provider).toBe("deepseek");
		ai.deepseekApiKey = "";
		const service = AiProviderService.getInstance();
		expect(service.isConfigured()).toBe(false);
		expect(service.model()).toBeNull();
		expect(created.deepseek).toHaveLength(0);
		expect(created.cloudflare).toHaveLength(0);
	});

	it("builds the Cloudflare model from the account and token (AC8 shape)", () => {
		useCloudflare();
		const picked = AiProviderService.getInstance().model();
		expect(picked?.provider).toBe("cloudflare");
		expect(picked?.label).toBe("@cf/meta/test-model");
		expect(created.cloudflare).toEqual([
			{ accountId: FAKE_ACCOUNT, apiToken: FAKE_TOKEN },
		]);
	});

	it("answers not configured when Cloudflare has no token, and never uses DeepSeek (AC3, AC4)", async () => {
		useCloudflare("");
		ai.deepseekApiKey = "deepseek-key-present";
		const res = await draft();
		expect(res.status).toBe(503);
		expect(JSON.stringify(res.data ?? res)).toContain("not configured");
		expect(created.cloudflare).toHaveLength(0);
		expect(created.deepseek).toHaveLength(0);
	});

	it("answers through Cloudflare and reports the model name (AC8 path)", async () => {
		useCloudflare();
		const res = await draft();
		expect(res.status).toBe(200);
		expect(res.data.text).toBe("Closed five tickets.");
		expect(res.data.model).toBe("@cf/meta/test-model");
		expect(created.deepseek).toHaveLength(0);
	});

	it("bounds the call: a signal is passed and the model is asked once (AC4, AC7)", async () => {
		useCloudflare();
		const model = textModel("ok") as MockLanguageModelV4;
		created.mock = model;
		await draft();
		expect(model.doGenerateCalls).toHaveLength(1);
		expect(model.doGenerateCalls[0]?.abortSignal).toBeInstanceOf(AbortSignal);
	});

	it("does not retry or fall back when the provider errors (AC4)", async () => {
		useCloudflare();
		ai.deepseekApiKey = "deepseek-key-present";
		const failing = new MockLanguageModelV4({
			doGenerate: async () => {
				/* @info - A retryable failure: the SDK would try again unless maxRetries is 0. */
				throw new APICallError({
					message: "upstream boom",
					url: "https://example.test",
					requestBodyValues: {},
					statusCode: 503,
					isRetryable: true,
				});
			},
		});
		created.mock = failing;
		const res = await draft();
		expect(res.status).toBe(503);
		expect(failing.doGenerateCalls).toHaveLength(1);
		expect(created.deepseek).toHaveLength(0);
	});

	it("builds no client when the plan or the switch says no (AC5)", async () => {
		useCloudflare();
		const spy = vi.spyOn(AiProviderService.getInstance(), "model");
		await getDb()
			.update(workspaces)
			.set({ aiFeatures: false })
			.where(eq(workspaces.id, team.workspace.id));
		expect((await draft()).status).toBe(403);
		await getDb()
			.update(workspaces)
			.set({ aiFeatures: true, plan: "starter" })
			.where(eq(workspaces.id, team.workspace.id));
		expect((await draft()).status).toBe(403);
		expect(spy).not.toHaveBeenCalled();
		expect(created.cloudflare).toHaveLength(0);
	});

	it("logs no prompt, token or account id when the provider fails (AC6)", async () => {
		useCloudflare();
		const lines: string[] = [];
		for (const level of ["info", "warn", "error", "debug"] as const) {
			vi.spyOn(logger, level).mockImplementation(((...a: unknown[]) => {
				lines.push(a.map(String).join(" "));
			}) as never);
		}
		created.mock = new MockLanguageModelV4({
			doGenerate: async () => {
				throw new Error(
					`failed for ${FAKE_TOKEN} and ${FAKE_ACCOUNT} with the Lagos site notes`,
				);
			},
		});
		const res = await draft("closed five tickets for the Lagos site");
		expect(res.status).toBe(503);
		const log = lines.join("\n");
		expect(log).toContain("[Assistant] provider call failed");
		for (const secret of [FAKE_TOKEN, FAKE_ACCOUNT, "Lagos site"]) {
			expect(log).not.toContain(secret);
		}
		expect(JSON.stringify(res)).not.toContain(FAKE_TOKEN);
	});
});
