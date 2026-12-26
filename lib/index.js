/**
 * DSH Connect LobsterAI — plugin entrypoint.
 *
 * Connects the locally signed-in LobsterAI (NetEase Youdao) account to
 * DeepSeek Harness:
 *
 *   createLobsteraiShim()       loopback HTTP surface (random port + per-process secret)
 *   createLobsteraiAdapter()    pi-ai provider registered into ctx.llm
 *   createLobsteraiQuota()      read-only credits snapshot for the settings card
 *   createLobsteraiCheckin()    daily auto check-in (default OFF, per-device-per-day)
 *   registerLobsteraiRoutes()   web routes (quota / catalog / status / checkin / save)
 *
 * The upstream is the app's own OpenAI-compatible proxy
 * (`${server}/api/proxy/v1/chat/completions`), so DSH's local tool execution
 * sees standard `tool_calls`.
 *
 * This plugin reads LobsterAI's own sqlite store (kv.auth_tokens) — it never
 * copies, seals, writes or refreshes credentials, and it shares nothing with
 * other plugins (no accounts, no credentials, no directories, no toggles).
 *
 * @module dsh-connect-lobsterai
 */

import z from "@deepseek-ai/schemastery";
import {
	FALLBACK_LOBSTERAI_MODELS,
	LOBSTERAI_PROVIDER,
	LOBSTERAI_PROVIDER_DISPLAY_NAME,
	catalogEntriesOf,
	chatModelsOf,
	enabledModelsOf,
	toPiModel,
} from "./lobsterai-catalog.js";
import { LobsteraiError, hasLobsteraiSession, invalidateCredentialCache, readLobsteraiSession } from "./lobsterai-credentials.js";
import { createLobsteraiDiscovery } from "./lobsterai-discovery.js";
import { createLobsteraiAdapter } from "./lobsterai-adapter.js";
import { createLobsteraiQuota } from "./lobsterai-quota.js";
import { LOBSTERAI_CATALOG_PATH, LOBSTERAI_CHECKIN_PATH, LOBSTERAI_QUOTA_PATH, LOBSTERAI_SAVE_PATH, LOBSTERAI_STATUS_PATH, WRITE_HEADER_NAME, registerLobsteraiRoutes } from "./lobsterai-routes.js";
import { configRootCandidates, defaultConfigRoot, settingsFilePath, sqliteStorePathIn } from "./lobsterai-paths.js";
import { createLobsteraiShim } from "./lobsterai-shim.js";
import { DEFAULT_BASE_URL, LobsteraiUpstream } from "./lobsterai-upstream.js";
import { WRITABLE_FIELDS, readStoredSettings, withStoredSettings, writeStoredSetting } from "./lobsterai-store.js";
import { armAutoCheckin, createLobsteraiCheckin } from "./lobsterai-checkin.js";

export {
	LOBSTERAI_PROVIDER,
	LOBSTERAI_PROVIDER_DISPLAY_NAME,
	FALLBACK_LOBSTERAI_MODELS,
	chatModelsOf,
	enabledModelsOf,
	toPiModel,
	catalogEntriesOf,
} from "./lobsterai-catalog.js";
export {
	LobsteraiError,
	hasLobsteraiSession,
	invalidateCredentialCache,
	readLobsteraiSession,
} from "./lobsterai-credentials.js";
export {
	LOBSTERAI_QUOTA_PATH,
	LOBSTERAI_CATALOG_PATH,
	LOBSTERAI_STATUS_PATH,
	LOBSTERAI_CHECKIN_PATH,
	LOBSTERAI_SAVE_PATH,
	WRITE_HEADER_NAME,
	registerLobsteraiRoutes,
} from "./lobsterai-routes.js";
export { LobsteraiUpstream, DEFAULT_BASE_URL } from "./lobsterai-upstream.js";
export { createLobsteraiShim } from "./lobsterai-shim.js";
export { createLobsteraiAdapter } from "./lobsterai-adapter.js";
export { createLobsteraiQuota } from "./lobsterai-quota.js";
export { createLobsteraiDiscovery } from "./lobsterai-discovery.js";
export { WRITABLE_FIELDS, readStoredSettings, withStoredSettings, writeStoredSetting } from "./lobsterai-store.js";
export { armAutoCheckin, createLobsteraiCheckin } from "./lobsterai-checkin.js";
export { configRootCandidates, defaultConfigRoot, settingsFilePath, sqliteStorePathIn, detectInstalledLobsteraiVersion, invalidateInstalledVersionCache } from "./lobsterai-paths.js";

const PLUGIN_ID = "dsh-connect-lobsterai";
const PLUGIN_NAME = "DSH Connect LobsterAI";
const LOBSTERAI_VERSION = "0.1.1";

/**
 * Diagnostic trail for the settings-presentation registration (sibling
 * convention: several separate ways to silently not appear, so record each).
 */
const presentationDiag = {};

/**
 * The plugin's Cordis name — the Loader and the Settings service key on it.
 * It must be the ENTRY ID, not a display title.
 */
const name = PLUGIN_ID;

/**
 * Services required before the provider may register.
 *
 * `inject: ["llm"]` is REQUIRED — touching `ctx.llm` without the declaration
 * throws and takes the whole plugin down silently. `webServer` and `settings`
 * mount later (or never), so they are NESTED injects inside `apply`.
 */
const inject = ["llm"];

/** The namespace the HOST actually serves this plugin's config under. */
function settingsNamespaceOf(ctx) {
	return ctx.fiber?.entry?.options?.id ?? PLUGIN_ID;
}

/**
 * The DEFAULT a schemastery field validates to, synchronously.
 *
 * This host's schemastery fork exposes the Standard Schema interface and its
 * `~standard.validate` answers synchronously for these simple fields; anything
 * async (or throwing) reads as "unknown" and the caller falls back safely.
 */
function defaultOfSchema(schema) {
	try {
		const validate = schema?.["~standard"]?.validate;
		if (typeof validate !== "function") return undefined;
		const probe = validate(undefined);
		if (probe && typeof probe.then === "function") return undefined;
		return probe?.value;
	} catch {
		return undefined;
	}
}

/**
 * Mark one schema field volatile — this is what makes it writable from a
 * settings form at all.
 *
 * DEFENDED, because the desktop host's schemastery (3.19.0, measured in the
 * app.asar) corrupts EVERY field through `volatile()`: a marked field
 * validates to `{}` no matter what the input or default was — array fields
 * come back as `{}` instead of `[]`. Verified against the live copy:
 * `z.array(z.string()).default([]).volatile()` then `validate({})` →
 * `{"ids":{}}`. The marker is only worth adopting when it round-trips, so the
 * marked schema is probed against the unmarked one's default and the
 * UNMARKED schema (still fully valid for the Loader) wins on any mismatch.
 */
function asVolatile(schema) {
	const candidate = schema;
	if (typeof candidate?.volatile !== "function") return schema;
	let marked;
	try {
		marked = candidate.volatile();
	} catch {
		return schema;
	}
	if (typeof marked !== "function") return schema;
	const unmarkedDefault = defaultOfSchema(candidate);
	const markedDefault = defaultOfSchema(marked);
	if (unmarkedDefault === undefined || markedDefault === undefined) {
		// Cannot prove the marker is safe — keep the honest schema.
		return schema;
	}
	return JSON.stringify(unmarkedDefault) === JSON.stringify(markedDefault) ? marked : schema;
}

/**
 * The settings SCHEMA the Loader reads.
 *
 * It MUST be a real schemastery schema: Cordis calls `.validate()` on it while
 * resolving the entry's config, and a plain object literal fails activation.
 *
 * `autoCheckIn` defaults to FALSE — the auto check-in never runs unless the
 * user explicitly enables it (the sibling-aligned contract).
 */
const Config = z.object({
	enabledModelIds: asVolatile(z.array(z.string()).default([])).description("在 DSH 模型选择器中启用的 LobsterAI 模型 id 列表。留空表示未配置，展示全部模型。"),
	configRoot: asVolatile(z.string().default("")).description("LobsterAI userData 目录（其 lobsterai.sqlite 为登录态文件）。留空自动探测平台默认位置。仅当 LobsterAI 数据被放在非默认位置时需要填写。"),
	baseUrl: asVolatile(z.string().default("")).description("LobsterAI 服务器地址覆盖。留空使用内置生产地址 https://lobsterai-server.youdao.com。"),
	autoCheckIn: asVolatile(z.boolean().default(false)).description("每日自动签到（默认关闭）。仅个人账号参与，每台设备每天一次，换账号不重置当日名额；开启后插件在 DSH 运行期间自动领取每日积分礼。"),
});

/**
 * The ticked ids, or `undefined` when the field is ABSENT/empty — the
 * "not yet configured → serve the whole catalog" state.
 */
function effectiveIds(config) {
	const ids = config?.enabledModelIds;
	if (!Array.isArray(ids) || ids.length === 0) return undefined;
	return ids.filter((entry) => typeof entry === "string");
}

/**
 * Read the session state for the status route / doctor, without leaking
 * secrets — only a truncated user id and the resolved file path.
 */
function sessionStateOf(configRoot = "") {
	const candidates = configRootCandidates(configRoot);
	const session = readLobsteraiSession(configRoot);
	return {
		signedIn: session !== undefined,
		userId: session?.userId ? `${session.userId.slice(0, 4)}…` : null,
		nickname: session?.nickname ? `${session.nickname.slice(0, 2)}***` : null,
		sessionPath: session?.path ?? null,
		candidates: candidates.map((root) => ({
			root,
			found: Boolean(readLobsteraiSession(root)?.path),
		})),
	};
}

/**
 * Wire the provider, the check-in scheduler and the routes.
 *
 * Every disposer hangs off one `ctx.effect`, so unloading the plugin releases
 * the shim's port, the adapter, the directory entry, the discovery callback,
 * the HTTP routes and the check-in timers — nothing outlives the plugin.
 */
function apply(ctx, config = { enabledModelIds: [], configRoot: "", baseUrl: "", autoCheckIn: false }) {
	let shim;
	let adapterRelease;
	let directoryRelease;
	let discoveryRelease;
	let disposed = false;
	/** The armed auto check-in scheduler's disposer, when it is running. */
	let checkinDisposer = undefined;
	const settingsNs = settingsNamespaceOf(ctx);

	/** Live config: the plugin's own file wins over the Loader value. */
	let current = withStoredSettings(config);
	/** A settings change to the config root must drop the cached session read. */
	const applyConfigChange = (previous) => {
		if (String(current?.configRoot ?? "") !== String(previous?.configRoot ?? "")) invalidateCredentialCache();
	};

	const upstream = new LobsteraiUpstream({
		configRoot: () => current.configRoot,
		baseUrl: () => current.baseUrl,
		// NOTE: no `clientVersion` getter — the activity slot endpoint gates on
		// a CALENDAR version and rejects this plugin's semver, so the upstream
		// resolves the installed app's version (or a calendar fallback) itself.
	});
	const discovery = createLobsteraiDiscovery(upstream);
	const quota = createLobsteraiQuota(upstream, () => current.configRoot);
	const checkin = createLobsteraiCheckin({ upstream });

	/**
	 * (Re-)arm the auto check-in scheduler to match the toggle. OFF by
	 * default; flipping the toggle re-arms or disarms without a reload.
	 */
	const syncCheckinScheduler = () => {
		if (checkinDisposer !== undefined) {
			checkinDisposer();
			checkinDisposer = undefined;
		}
		if (disposed || current.autoCheckIn !== true) return;
		checkinDisposer = armAutoCheckin({
			checkin,
			onStateChange: () => {
				try {
					ctx.emit?.("llm/models-updated", LOBSTERAI_PROVIDER);
				} catch {}
			},
		});
	};

	try {
		shim = createLobsteraiShim({
			upstream,
			modelsProvider: () => {
				try {
					return enabledModelsOf(discovery.current(), effectiveIds(current));
				} catch {
					return undefined;
				}
			},
			quotaProvider: () => quota.snapshot(),
		});

		// The adapter is built synchronously, like the siblings do: model rows
		// read the shim origin LAZILY (it is undefined until the socket is
		// listening), and the ready callback invalidates + replaces so the host
		// rebuilds the descriptors with the real `http://127.0.0.1:<port>/v1`.
		// The `/v1` suffix is REQUIRED: pi-ai treats `baseUrl` as the OpenAI SDK's
		// `baseURL` and appends `/chat/completions` verbatim, while the shim routes
		// live under `/v1/*`. Passing the bare origin makes every chat request
		// 404 with `no route for POST /chat/completions`.
		const shimBaseUrl = () => {
			const origin = shim.baseUrlSync();
			return origin === undefined ? undefined : `${origin}/v1`;
		};
		const { adapter, invalidate } = createLobsteraiAdapter({
			baseUrl: shimBaseUrl,
			modelsProvider: () => enabledModelsOf(discovery.current(), effectiveIds(current)),
			resolveToken: () => shim.token(),
		});
		let invalidateAdapter = invalidate;
		const notifyAdapters = () => {
			if (disposed) return;
			invalidateAdapter?.();
			try {
				adapterRelease?.replace?.([LOBSTERAI_PROVIDER]);
			} catch {}
		};

		adapterRelease = ctx.llm.registerAdapter([LOBSTERAI_PROVIDER], adapter);
		directoryRelease = ctx.llm.registerConfigurableProviders([{
			provider: LOBSTERAI_PROVIDER,
			displayName: LOBSTERAI_PROVIDER_DISPLAY_NAME,
			settingsNs,
			settingsPath: [],
			declared: false,
		}]);

		ctx.effect(() => () => {
			disposed = true;
			checkinDisposer?.();
			checkinDisposer = undefined;
			adapterRelease?.();
			directoryRelease?.();
			discoveryRelease?.();
			shim?.close();
			shim = undefined;
		});

		try {
			discoveryRelease = ctx.llm.registerModelDiscovery(settingsNs, async (request) => {
				if (request.provider !== undefined && request.provider !== LOBSTERAI_PROVIDER) return [];
				await discovery.refresh().catch(() => {});
				const rows = enabledModelsOf(discovery.current(), effectiveIds(current));
				return rows.map((row) => {
					const maxTokens = Number(row?.maxTokens);
					return {
						id: String(row.modelId),
						name: String(row?.modelName ?? row.modelId),
						contextWindow: Number(row.contextWindow),
						...(Number.isInteger(maxTokens) && maxTokens > 0 ? { maxTokens } : {}),
						inputModalities: row?.supportsImage === true ? ["text", "image"] : ["text"],
					};
				});
			});
		} catch (error) {
			ctx.logger?.error?.("dsh-connect-lobsterai: model discovery registration failed", error);
		}

		// Warm the catalog and re-arm the adapter once the shim is listening.
		shim.ready.then(() => {
			if (disposed) return;
			notifyAdapters();
			discovery.refresh({ force: true }).then(() => {
				notifyAdapters();
				try {
					ctx.emit?.("llm/models-updated", LOBSTERAI_PROVIDER);
				} catch {}
			}).catch(() => {});
		}).catch((error) => {
			ctx.logger?.error?.("dsh-connect-lobsterai: shim failed to start", error);
		});

		// Settings presentation, via a NESTED `ctx.inject(["settings"], ...)`.
		// The soft probe can run before the settings service exists, which is
		// why the sibling's namespace once never appeared; the inject child is
		// held back until the service is mounted.
		const presentationOwner = ctx.fiber;
		try {
			if (typeof ctx.inject === "function") {
				ctx.inject(["settings"], (settingsCtx) => {
					presentationDiag.injectRan = true;
					const settings = settingsCtx.settings;
					if (settings === undefined || typeof settings.configure !== "function") return;
					const claim = () => {
						presentationDiag.effectRan = true;
						const dispose = settings.configure({ auto: false }, presentationOwner);
						presentationDiag.configureRan = true;
						return dispose;
					};
					if (typeof settingsCtx.effect === "function") settingsCtx.effect.call(settingsCtx, claim);
					else claim();
				});
			}
		} catch (error) {
			presentationDiag.error = error?.message ?? String(error);
			ctx.logger?.error?.("dsh-connect-lobsterai: settings presentation registration failed", error);
		}

		const onSettingsChanged = (next) => {
			const previous = current;
			if (next !== undefined) current = withStoredSettings(next);
			applyConfigChange(previous);
			notifyAdapters();
			syncCheckinScheduler();
		};
		try {
			ctx.on("loader/volatile-update", onSettingsChanged);
		} catch {}

		ctx.inject(["webServer"], (webCtx) => {
			try {
				const disposeRoutes = registerLobsteraiRoutes(webCtx, {
					quotaView: ({ force } = {}) => quota.view({ force }),
					discovery: () => discovery,
					catalogView: async () => {
						await discovery.refresh().catch(() => {});
						const rows = discovery.current();
						return {
							ok: true,
							source: discovery.describe().source,
							models: catalogEntriesOf(rows),
							enabled: effectiveIds(current) ?? null,
							error: null,
						};
					},
					statusView: () => ({
						ok: true,
						plugin: PLUGIN_ID,
						version: LOBSTERAI_VERSION,
						provider: LOBSTERAI_PROVIDER,
						session: sessionStateOf(current.configRoot),
						catalog: discovery.describe(),
						presentation: { ...presentationDiag },
						baseUrl: upstream.baseUrl(),
						checkin: checkin.view(),
					}),
					checkinView: () => checkin.view(),
					checkinRun: ({ force } = {}) => checkin.runAttempt({ force }),
					writableFields: () => WRITABLE_FIELDS,
					writeField: (field, value) => writeStoredSetting(field, value),
					readSettings: () => readStoredSettings(),
					onApplied: (field, value) => {
						const previous = current;
						const next = { ...current };
						if (field === "enabledModelIds" && Array.isArray(value)) {
							next.enabledModelIds = value.filter((id) => typeof id === "string");
						} else if (field === "configRoot" && typeof value === "string") {
							next.configRoot = value;
						} else if (field === "baseUrl" && typeof value === "string") {
							next.baseUrl = value;
						} else if (field === "autoCheckIn" && typeof value === "boolean") {
							next.autoCheckIn = value;
						} else {
							return;
						}
						current = next;
						applyConfigChange(previous);
						notifyAdapters();
						syncCheckinScheduler();
					},
				});
				ctx.effect(() => () => disposeRoutes());
			} catch (error) {
				ctx.logger?.error?.("dsh-connect-lobsterai: web route registration failed", error);
			}
		});

		// LAST: the auto check-in scheduler, so a settled shim/session backs the
		// first attempt. OFF (no timer at all) unless the toggle is on.
		syncCheckinScheduler();
	} catch (error) {
		disposed = true;
		checkinDisposer?.();
		checkinDisposer = undefined;
		ctx.logger?.error?.("dsh-connect-lobsterai: provider registration failed", error);
		adapterRelease?.();
		directoryRelease?.();
		discoveryRelease?.();
		shim?.close();
		shim = undefined;
	}
}

const src_default = {
	name,
	inject,
	apply,
};

export { Config, PLUGIN_ID, PLUGIN_NAME, LOBSTERAI_VERSION, apply, effectiveIds, inject, name, settingsNamespaceOf, presentationDiag, sessionStateOf };
export default src_default;
