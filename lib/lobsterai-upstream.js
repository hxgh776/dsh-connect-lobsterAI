/**
 * The LobsterAI upstream, as the desktop client speaks it.
 *
 * Every endpoint here was verified live against a signed-in LobsterAI desktop
 * 2026.11.16 client (see docs/protocol.md for the evidence):
 *
 *   POST {base}/api/proxy/v1/chat/completions   OpenAI-compatible, SSE or JSON
 *   GET  {base}/api/models/available            full model catalog
 *   GET  {base}/api/user/quota                  plan + credits snapshot
 *   GET  {base}/api/client-activities/slot      daily check-in activity slot
 *   GET  {base}/api/client-activities/<code>/context   check-in state
 *   POST {base}/api/client-activities/<code>/actions/check_in   the claim
 *
 * Auth is the desktop app's own access token, sent as
 * `Authorization: Bearer <accessToken>` — the exact header pair the app
 * itself sends through its `${server}/api/proxy/v1` provider. Activity
 * (check-in) reads additionally send `Cache-Control: no-store`, matching the
 * app's activity request path.
 *
 * @module dsh-connect-lobsterai/upstream
 */

import { randomUUID } from "node:crypto";
import { LobsteraiError, readLobsteraiSession } from "./lobsterai-credentials.js";
import { configRootCandidates, detectInstalledLobsteraiVersion } from "./lobsterai-paths.js";

/** Production server base, the packaged app's default (`getServerApiBaseUrl`). */
export const DEFAULT_BASE_URL = "https://lobsterai-server.youdao.com";

/** The OpenAI-compatible proxy the signed-in app routes chat through. */
export const PROXY_BASE_PATH = "/api/proxy/v1";

/** Activity placement + container api version constants (from the app). */
export const ACTIVITY_PLACEMENT_DESKTOP_SIDEBAR = "desktop_sidebar";
export const ACTIVITY_CONTAINER_API_VERSION_DAILY_CHECK_IN = 2;

/** Activity lifecycle/claim constants (from the app's renderer). */
export const ACTIVITY_TYPE_DAILY_CHECK_IN = "daily_check_in";
export const ACTIVITY_ACTION_CHECK_IN = "check_in";

/**
 * Server activity error codes (from the app's `ActivityServerErrorCode`).
 * `9095` is not a LobsterAI code — it is the dsh-connect-trae sibling's
 * "already claimed today" upstream code, which this plugin ALSO treats as
 * claimed-today to keep the auto check-in semantics aligned across siblings.
 */
export const ACTIVITY_ERROR = Object.freeze({
	NotActive: 51101,
	LoginRequired: 51102,
	ActionInvalid: 51103,
	AlreadyClaimed: 51104,
	ConfigInvalid: 51105,
	RevisionMismatch: 51106,
	/** trae-sibling semantics: upstream says this device already claimed today. */
	AlreadyClaimedTraeStyle: 9095,
});

/** Codes this plugin accepts as "今日已领取" on the claim path. */
/** @type {ReadonlySet<number>} */
export const ALREADY_CLAIMED_CODES = Object.freeze(new Set([
	ACTIVITY_ERROR.AlreadyClaimed,
	ACTIVITY_ERROR.AlreadyClaimedTraeStyle,
]));

/** Build one `daily-check-in-<uuid>` idempotency key (≤ 64 chars, app's shape). */
export function createIdempotencyKey() {
	const suffix = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
	return `daily-check-in-${suffix}`.slice(0, 64);
}

/**
 * Map an upstream failure to the plugin's error kinds.
 *
 * The server wraps business errors in `{code, message}` envelopes (HTTP 200
 * or an error status); session death surfaces as HTTP 401/403.
 */
function classifyFailure(httpStatus, businessCode, message) {
	if (httpStatus === 401 || httpStatus === 403) {
		return new LobsteraiError(
			"LobsterAI 登录态已失效（请打开 LobsterAI 桌面端刷新登录后重试）",
			"session_dead",
			{ httpStatus },
		);
	}
	if (httpStatus === 429) {
		return new LobsteraiError("LobsterAI 上游限流，请稍后重试", "rate_limited", { httpStatus });
	}
	if (httpStatus >= 500) {
		return new LobsteraiError(`LobsterAI 上游服务错误：HTTP ${httpStatus}`, "upstream", { httpStatus });
	}
	if (httpStatus >= 400) {
		return new LobsteraiError(`LobsterAI 上游拒绝请求：HTTP ${httpStatus} ${message}`.trim(), "client", { httpStatus });
	}
	return new LobsteraiError(message || "LobsterAI 上游调用失败", "upstream", { httpStatus, businessCode });
}

/**
 * Read a `{code, message, data}` envelope, mapping failures to LobsteraiError
 * with the business code attached (the check-in service branches on it).
 */
async function readEnvelope(response) {
	let body;
	try {
		body = await response.json();
	} catch {
		if (!response.ok) throw classifyFailure(response.status, undefined, `HTTP ${response.status}`);
		throw classifyFailure(response.status, undefined, "上游返回了无法解析的响应");
	}
	const code = body?.code;
	const ok = response.ok && (code === 0 || code === "0");
	if (!ok) {
		throw classifyFailure(
			response.status,
			code,
			String(body?.message ?? body?.msg ?? ""),
		);
	}
	return body?.data;
}

/**
 * One LobsterAI upstream client. Holds no secrets — the access token is read
 * from LobsterAI's own sqlite store through the credentials module on every
 * call.
 */
export class LobsteraiUpstream {
	/**
	 * @param {object} [options]
	 * @param {() => string} [options.configRoot] live settings getter for the userData override
	 * @param {() => string} [options.baseUrl] live settings getter for the server base override
	 * @param {() => string} [options.clientVersion] version string sent as `clientVersion` on activity reads
	 * @param {number} [options.timeoutMs] per-call timeout for non-stream calls
	 */
	constructor({ configRoot = () => "", baseUrl = () => "", clientVersion = () => "", timeoutMs = 30_000 } = {}) {
		this.getConfigRoot = configRoot;
		this.getBaseUrl = baseUrl;
		this.getClientVersion = clientVersion;
		this.timeoutMs = timeoutMs;
	}

	/** The effective server base for the current settings. */
	baseUrl() {
		const override = String(this.getBaseUrl?.() ?? "").trim().replace(/\/+$/, "");
		return override !== "" ? override : DEFAULT_BASE_URL;
	}

	/** The access TOKEN for the current settings, or throw `not_signed_in`. */
	requireSession() {
		const session = readLobsteraiSession(this.getConfigRoot?.() ?? "");
		if (!session) {
			throw new LobsteraiError("未检测到本机 LobsterAI 登录态，请先在 LobsterAI 桌面端登录", "not_signed_in");
		}
		return session;
	}

	/**
	 * The full model catalog as the server publishes it.
	 *
	 * @returns {Promise<Array<object>>} raw model rows (`modelId`, `apiFormat`, `contextWindow`, …)
	 */
	async listModels() {
		const session = this.requireSession();
		let response;
		try {
			response = await fetch(`${this.baseUrl()}/api/models/available`, {
				headers: {
					Accept: "application/json",
					Authorization: `Bearer ${session.accessToken}`,
				},
				signal: AbortSignal.timeout(this.timeoutMs),
			});
		} catch (error) {
			throw new LobsteraiError(`无法连接 LobsterAI 上游：${error?.message ?? error}`, "network", { cause: error });
		}
		const data = await readEnvelope(response);
		if (!Array.isArray(data)) {
			throw new LobsteraiError("LobsterAI 模型目录返回了意外的结构", "upstream");
		}
		return data;
	}

	/**
	 * POST one chat completion and hand back the raw Response for streaming.
	 *
	 * The body is the OpenAI chat-completions shape DSH/pi-ai already builds —
	 * the proxy is OpenAI-compatible by the app's own `apiFormat: "openai"`
	 * wiring, so the shim passes it through after stripping nothing.
	 *
	 * @param {object} body OpenAI chat-completions request body
	 * @param {{ signal?: AbortSignal }} [options]
	 * @returns {Promise<Response>}
	 */
	async chatCompletion(body, { signal } = {}) {
		const session = this.requireSession();
		let response;
		try {
			response = await fetch(`${this.baseUrl()}${PROXY_BASE_PATH}/chat/completions`, {
				method: "POST",
				headers: {
					Accept: body?.stream === true ? "text/event-stream" : "application/json",
					"Content-Type": "application/json",
					Authorization: `Bearer ${session.accessToken}`,
				},
				body: JSON.stringify(body ?? {}),
				signal,
			});
		} catch (error) {
			if (error?.name === "AbortError") throw error;
			throw new LobsteraiError(`无法连接 LobsterAI 上游：${error?.message ?? error}`, "network", { cause: error });
		}
		if (!response.ok) {
			const text = await response.text().catch(() => "");
			throw classifyFailure(response.status, undefined, text.slice(0, 200));
		}
		return response;
	}

	/**
	 * The quota snapshot: plan, daily credits and free credits.
	 *
	 * @returns {Promise<object>} the envelope's `data` object
	 */
	async fetchQuota() {
		const session = this.requireSession();
		let response;
		try {
			response = await fetch(`${this.baseUrl()}/api/user/quota`, {
				headers: {
					Accept: "application/json",
					Authorization: `Bearer ${session.accessToken}`,
				},
				signal: AbortSignal.timeout(this.timeoutMs),
			});
		} catch (error) {
			throw new LobsteraiError(`无法连接 LobsterAI 上游：${error?.message ?? error}`, "network", { cause: error });
		}
		return readEnvelope(response);
	}

	/**
	 * The activity slot for the desktop-sidebar placement (read-only).
	 *
	 * The server GATES this endpoint on `clientVersion` (calendar versions
	 * answer the slot; semantic versions get `slotState: "empty"` — verified
	 * live), so the version sent here resolves to the installed app's
	 * version, falling back to a calendar version for today. A caller that
	 * has its own idea can still override via the `clientVersion` getter.
	 *
	 * @returns {Promise<object>} `{slotState, activity?}` — activity is absent when no campaign runs
	 */
	async activitySlot() {
		const session = this.requireSession();
		const query = new URLSearchParams({
			placement: ACTIVITY_PLACEMENT_DESKTOP_SIDEBAR,
			clientVersion: String(this.getClientVersion?.() ?? "").trim() || detectInstalledLobsteraiVersion(configRootCandidates(this.getConfigRoot?.() ?? "")),
			containerApiVersion: String(ACTIVITY_CONTAINER_API_VERSION_DAILY_CHECK_IN),
			platform: process.platform,
		});
		let response;
		try {
			response = await fetch(`${this.baseUrl()}/api/client-activities/slot?${query}`, {
				headers: {
					Accept: "application/json",
					Authorization: `Bearer ${session.accessToken}`,
					"Cache-Control": "no-store",
				},
				signal: AbortSignal.timeout(this.timeoutMs),
			});
		} catch (error) {
			throw new LobsteraiError(`无法连接 LobsterAI 上游：${error?.message ?? error}`, "network", { cause: error });
		}
		return readEnvelope(response);
	}

	/**
	 * The activity context: check-in state for the signed-in account (read-only).
	 *
	 * @param {string} activityCode descriptor activity code
	 * @param {number} configRevision descriptor config revision
	 * @returns {Promise<object>} `{lifecycleState, authenticated, state, actions, …}`
	 */
	async activityContext(activityCode, configRevision) {
		const session = this.requireSession();
		const query = new URLSearchParams({ configRevision: String(configRevision) });
		let response;
		try {
			response = await fetch(`${this.baseUrl()}/api/client-activities/${encodeURIComponent(activityCode)}/context?${query}`, {
				headers: {
					Accept: "application/json",
					Authorization: `Bearer ${session.accessToken}`,
					"Cache-Control": "no-store",
				},
				signal: AbortSignal.timeout(this.timeoutMs),
			});
		} catch (error) {
			throw new LobsteraiError(`无法连接 LobsterAI 上游：${error?.message ?? error}`, "network", { cause: error });
		}
		return readEnvelope(response);
	}

	/**
	 * Execute the daily check-in claim (the only consuming call this plugin
	 * can make, and only when the user enabled the auto check-in or pressed
	 * the card's button).
	 *
	 * @param {string} activityCode descriptor activity code
	 * @param {number} configRevision descriptor config revision
	 * @param {string} idempotencyKey `daily-check-in-<uuid>` key (≤ 64 chars)
	 * @returns {Promise<object>} the envelope's `data` (`{result: {creditsGranted, …}, context}`)
	 */
	async claimCheckin(activityCode, configRevision, idempotencyKey) {
		const session = this.requireSession();
		let response;
		try {
			response = await fetch(`${this.baseUrl()}/api/client-activities/${encodeURIComponent(activityCode)}/actions/${encodeURIComponent(ACTIVITY_ACTION_CHECK_IN)}`, {
				method: "POST",
				headers: {
					Accept: "application/json",
					"Content-Type": "application/json",
					Authorization: `Bearer ${session.accessToken}`,
					"Cache-Control": "no-store",
				},
				body: JSON.stringify({ configRevision, idempotencyKey, payload: {} }),
				signal: AbortSignal.timeout(this.timeoutMs),
			});
		} catch (error) {
			throw new LobsteraiError(`无法连接 LobsterAI 上游：${error?.message ?? error}`, "network", { cause: error });
		}
		return readEnvelope(response);
	}
}
