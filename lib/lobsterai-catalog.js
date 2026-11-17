/**
 * The model catalog: LobsterAI server rows → pi-ai model descriptors.
 *
 * DSH rejects an entire provider on ONE malformed row (`INVALID_MODEL_CONTEXT`
 * — a model without a positive-integer context window takes every other model
 * down with it), so normalization is conservative:
 *
 * - only rows with `apiFormat === "openai"` are offered (the loopback shim
 *   speaks OpenAI chat completions; any other api format has no route);
 * - only rows with a positive-integer `contextWindow` pass;
 * - rows with `accessible === false` are skipped — they exist in the catalog
 *   but the signed-in account cannot call them (verified live: two such rows);
 * - a cached catalog is preferred, and the embedded fallback serves when the
 *   cache is empty AND the server is unreachable — an offline start must not
 *   wipe the user's saved selection.
 *
 * @module dsh-connect-lobsterai/catalog
 */

/** Provider id every registration in this plugin keys on. */
export const LOBSTERAI_PROVIDER = "lobsterai";

/** Provider display name in DSH's picker. */
export const LOBSTERAI_PROVIDER_DISPLAY_NAME = "LobsterAI（有道）";

/** Fallback context window for rows missing `maxTokens` (the server publishes none). */
const FALLBACK_MAX_TOKENS = 32_000;

/**
 * The catalog captured live from a signed-in LobsterAI desktop 2026.11.16
 * (`GET /api/models/available`, 2026-11-16). Serves when no cached copy
 * exists and the server cannot be reached, so a first-run offline install
 * still shows real models. Shape mirrors the wire rows this plugin caches
 * (`description` and other prose fields dropped — never rendered).
 */
export const FALLBACK_LOBSTERAI_MODELS = [
	{ modelId: "deepseek-flash", modelName: "DeepSeek-V4.1-Flash", apiFormat: "openai", contextWindow: 400000, costMultiplier: 0.05, supportsImage: true, supportsThinking: true, accessible: true },
	{ modelId: "deepseek-v4-pro", modelName: "DeepSeek-V4-Pro", apiFormat: "openai", contextWindow: 1000000, costMultiplier: 0.26, supportsImage: false, supportsThinking: true, accessible: true },
	{ modelId: "qwen3.8-max", modelName: "Qwen3.8-Max", apiFormat: "openai", contextWindow: 1000000, costMultiplier: 0.91, supportsImage: true, supportsThinking: true, accessible: true },
	{ modelId: "qwen3.8-flash", modelName: "Qwen3.8-Flash", apiFormat: "openai", contextWindow: 1000000, costMultiplier: 0.06, supportsImage: true, supportsThinking: true, accessible: true },
	{ modelId: "glm-5.3-flashx", modelName: "GLM-5.3-FlashX", apiFormat: "openai", contextWindow: 1000000, costMultiplier: 0.15, supportsImage: true, supportsThinking: true, accessible: true },
	{ modelId: "glm-5.3-flash", modelName: "GLM-5.3-Flash", apiFormat: "openai", contextWindow: 1000000, costMultiplier: 0.06, supportsImage: true, supportsThinking: true, accessible: true },
	{ modelId: "glm-5.3", modelName: "GLM-5.3", apiFormat: "openai", contextWindow: 1000000, costMultiplier: 1.08, supportsImage: false, supportsThinking: true, accessible: true },
	{ modelId: "kimi-k3.1-pro", modelName: "Kimi-K3.1-Pro", apiFormat: "openai", contextWindow: 1048576, costMultiplier: 0.88, supportsImage: true, supportsThinking: true, accessible: true },
	{ modelId: "kimi-k2.8-preview", modelName: "Kimi-K2.8-Preview", apiFormat: "openai", contextWindow: 1048576, costMultiplier: 0.4, supportsImage: false, supportsThinking: true, accessible: true },
	{ modelId: "MiniMax-M3.1-Flash", modelName: "MiniMax-M3.1-Flash", apiFormat: "openai", contextWindow: 1000000, costMultiplier: 0.1, supportsImage: true, supportsThinking: true, accessible: true },
	{ modelId: "MiniMax-M3", modelName: "MiniMax-M3", apiFormat: "openai", contextWindow: 1000000, costMultiplier: 0.35, supportsImage: false, supportsThinking: true, accessible: true },
	{ modelId: "doubao-seed-2-1-pro-260915", modelName: "Doubao-Seed-2.1-Pro", apiFormat: "openai", contextWindow: 256000, costMultiplier: 0.55, supportsImage: true, supportsThinking: true, accessible: true },
	{ modelId: "qwen4-max", modelName: "Qwen4-Max", apiFormat: "openai", contextWindow: 1000000, costMultiplier: 1.2, supportsImage: true, supportsThinking: true, accessible: true },
	{ modelId: "kimi-k3.1-pro-highspeed", modelName: "Kimi-K3.1-Pro-Highspeed", apiFormat: "openai", contextWindow: 1048576, costMultiplier: 1.1, supportsImage: true, supportsThinking: true, accessible: true },
	{ modelId: "qwen3.8-omni-flash", modelName: "Qwen3.8-Omni-Flash", apiFormat: "openai", contextWindow: 1000000, costMultiplier: 0.15, supportsImage: true, supportsThinking: true, accessible: true },
	{ modelId: "deepseek-v4-flash-vision-exp", modelName: "DeepSeek-V4-Flash-Vision-Exp", apiFormat: "openai", contextWindow: 400000, costMultiplier: 0.05, supportsImage: true, supportsThinking: true, accessible: true },
	{ modelId: "deepseek-v4-flash", modelName: "DeepSeek-V4-Flash", apiFormat: "openai", contextWindow: 400000, costMultiplier: 0.12, supportsImage: false, supportsThinking: true, accessible: true },
	{ modelId: "qwen3.7-max", modelName: "Qwen3.7-Max", apiFormat: "openai", contextWindow: 1000000, costMultiplier: 0.7, supportsImage: true, supportsThinking: true, accessible: true },
	{ modelId: "qwen3.7-plus", modelName: "Qwen3.7-Plus", apiFormat: "openai", contextWindow: 1000000, costMultiplier: 0.2, supportsImage: false, supportsThinking: true, accessible: true },
	{ modelId: "glm-5.2", modelName: "GLM-5.2", apiFormat: "openai", contextWindow: 400000, costMultiplier: 0.3, supportsImage: false, supportsThinking: true, accessible: true },
];

/**
 * Extract the chat models a completion picker may offer from raw server rows.
 *
 * @param {Array<object>} rows raw `/api/models/available` rows
 * @returns {Array<object>} normalized rows, server order preserved
 */
export function chatModelsOf(rows) {
	if (!Array.isArray(rows)) return [];
	const seen = new Set();
	const out = [];
	for (const row of rows) {
		const id = String(row?.modelId ?? "").trim();
		if (id === "" || seen.has(id)) continue;
		if (row?.apiFormat !== undefined && row.apiFormat !== "openai") continue;
		if (row?.accessible === false) continue;
		const contextWindow = Number(row?.contextWindow);
		if (!Number.isInteger(contextWindow) || contextWindow <= 0) continue;
		seen.add(id);
		out.push(row);
	}
	return out;
}

/**
 * Build one pi-ai model descriptor from a normalized server row.
 *
 * `cost` is all zeros on purpose: LobsterAI bills 积分 by a per-model
 * time-of-day multiplier on the ACCOUNT, not per-token — surface pricing
 * would be a lie. The multiplier stays visible in the model NAME, exactly as
 * the server publishes it.
 *
 * `reasoning_effort` is deliberately NOT advertised (`supportsReasoningEffort:
 * false`): the desktop app drives thinking through its own
 * `thinkingConfig`/`lobsterai-options-v1` channel, and whether the OpenAI
 * proxy accepts a bare `reasoning_effort` field is UNVERIFIED. Sending an
 * unverified field risks a hard upstream reject, so DSH gets no thinking
 * selector for these models; the server applies its own default level
 * (verified live: `defaultLevel` per model, e.g. `high`).
 *
 * @param {object} row normalized row from {@link chatModelsOf}
 * @param {string} baseUrl the loopback shim's `/v1` origin
 * @param {string} [providerId] provider id these rows advertise under
 */
export function toPiModel(row, baseUrl, providerId = LOBSTERAI_PROVIDER) {
	const multiplier = Number(row?.costMultiplier);
	const display = String(row?.modelName ?? row?.modelId);
	const name = Number.isFinite(multiplier) && multiplier > 0 ? `${display} · x${multiplier}` : display;
	const maxTokens = Number(row?.maxTokens);
	return {
		id: String(row.modelId),
		name,
		api: "openai-completions",
		provider: providerId,
		baseUrl,
		input: row?.supportsImage === true ? ["text", "image"] : ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		reasoning: row?.supportsThinking === true,
		contextWindow: Number(row.contextWindow),
		...(Number.isInteger(maxTokens) && maxTokens > 0 ? { maxTokens } : { maxTokens: FALLBACK_MAX_TOKENS }),
		compat: { supportsReasoningEffort: false },
	};
}

/**
 * The model rows the picker offers, honoring the enabled-ids selection.
 *
 * An ABSENT selection (`undefined`) means "not yet configured" and serves the
 * whole catalog; a present array filters by id and never reorders — server
 * order is the display order.
 *
 * @param {Array<object>} rows normalized rows
 * @param {Array<string> | undefined} enabledIds ticked ids, or undefined for all
 */
export function enabledModelsOf(rows, enabledIds) {
	if (!Array.isArray(enabledIds)) return rows;
	const wanted = new Set(enabledIds);
	return rows.filter((row) => wanted.has(String(row.modelId)));
}

/** The `{id, name}` rows the settings card's checklist renders. */
export function catalogEntriesOf(rows) {
	return rows.map((row) => ({
		id: String(row.modelId),
		name: String(row?.modelName ?? row.modelId),
	}));
}
