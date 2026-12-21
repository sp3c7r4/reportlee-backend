import { createDeepSeek } from "@ai-sdk/deepseek";
import { type CloudflareLanguageModelId, createAI } from "agents/models/ai-sdk";
import type { LanguageModel } from "ai";
import { config } from "@/config";

const DEEPSEEK_MODEL = "deepseek-chat";

export interface AiModel {
	model: LanguageModel;
	/** @info - The model name shown to the caller, never a key or an account id. */
	label: string;
	provider: "deepseek" | "cloudflare";
}

/**
 * @info - The one place that decides which provider answers (cloudflare-ai-provider D1). Built per call so a
 * changed key needs no restart. A provider with no credentials returns null: the caller says "not configured"
 * and nothing is sent to the other provider (D5), because report text must only reach the provider the
 * privacy page names.
 */
export class AiProviderService {
	private static instance: AiProviderService;
	static getInstance() {
		if (!AiProviderService.instance)
			AiProviderService.instance = new AiProviderService();
		return AiProviderService.instance;
	}
	private constructor() {}

	/** @info - Credentials present for the chosen provider. Cheap, so a gate can ask before any client exists. */
	isConfigured = (): boolean => {
		const ai = config.assistant;
		return ai.provider === "cloudflare"
			? Boolean(ai.cloudflare.accountId && ai.cloudflare.apiToken)
			: Boolean(ai.deepseekApiKey);
	};

	modelName = (): string =>
		config.assistant.provider === "cloudflare"
			? config.assistant.cloudflare.model
			: DEEPSEEK_MODEL;

	model = (): AiModel | null => {
		const ai = config.assistant;
		if (ai.provider === "cloudflare") {
			const { accountId, apiToken, model } = ai.cloudflare;
			if (!accountId || !apiToken) return null;
			const cloudflare = createAI({ accountId, apiToken });
			return {
				model: cloudflare(model as CloudflareLanguageModelId),
				label: model,
				provider: "cloudflare",
			};
		}
		if (!ai.deepseekApiKey) return null;
		return {
			model: createDeepSeek({ apiKey: ai.deepseekApiKey })(DEEPSEEK_MODEL),
			label: DEEPSEEK_MODEL,
			provider: "deepseek",
		};
	};
}
