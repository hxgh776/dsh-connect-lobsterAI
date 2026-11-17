/**
 * Type declarations for `dsh-connect-lobsterai` — the shape the host, the
 * client half, and the CLI tools rely on. The implementation is plain ESM
 * JavaScript.
 */

export const LOBSTERAI_PROVIDER: "lobsterai";
export const LOBSTERAI_PROVIDER_DISPLAY_NAME: string;
export const PLUGIN_ID: "dsh-connect-lobsterai";
export const PLUGIN_NAME: string;
export const LOBSTERAI_VERSION: string;
export const DEFAULT_BASE_URL: string;
export const PROXY_BASE_PATH: string;
export const ACTIVITY_TYPE_DAILY_CHECK_IN: string;
export const ACTIVITY_ACTION_CHECK_IN: string;
export const ACTIVITY_ERROR: Readonly<Record<string, number>>;
export const ALREADY_CLAIMED_CODES: ReadonlySet<number>;
export function createIdempotencyKey(): string;

export interface LobsteraiModelRow {
	modelId: string;
	modelName?: string;
	presetId?: string | null;
	provider?: string;
	apiFormat?: string;
	contextWindow?: number;
	maxTokens?: number;
	costMultiplier?: number;
	supportsImage?: boolean;
	supportsThinking?: boolean;
	thinkingConfig?: object | null;
	requestCapabilities?: string[];
	supportsToolCalling?: boolean | null;
	agenticReady?: boolean | null;
	accessible?: boolean;
	busy?: boolean;
	restrictionHint?: string | null;
	limitedFree?: boolean;
}

export interface PiAiModelDescriptor {
	id: string;
	name: string;
	api: "openai-completions";
	provider: string;
	baseUrl: string;
	input: string[];
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
	reasoning: boolean;
	contextWindow: number;
	maxTokens: number;
	compat: { supportsReasoningEffort: boolean };
}

/** Normalize raw server rows into the chat models a picker may offer. */
export function chatModelsOf(rows: unknown[]): LobsteraiModelRow[];
/** Filter normalized rows by the enabled-ids selection (undefined = all). */
export function enabledModelsOf(rows: LobsteraiModelRow[], enabledIds: string[] | undefined): LobsteraiModelRow[];
/** Build one pi-ai model descriptor from a normalized row. */
export function toPiModel(row: LobsteraiModelRow, baseUrl: string, providerId?: string): PiAiModelDescriptor;
/** `{id, name}` rows the settings card's checklist renders. */
export function catalogEntriesOf(rows: LobsteraiModelRow[]): Array<{ id: string; name: string }>;
export const FALLBACK_LOBSTERAI_MODELS: LobsteraiModelRow[];

export type LobsteraiErrorKind =
	| "not_signed_in"
	| "session_dead"
	| "network"
	| "upstream"
	| "client"
	| "rate_limited";

export class LobsteraiError extends Error {
	constructor(message: string, kind: LobsteraiErrorKind, meta?: { httpStatus?: number; businessCode?: number | string; cause?: unknown });
	kind: LobsteraiErrorKind;
	httpStatus?: number;
	businessCode?: number | string;
}

export interface LobsteraiSession {
	accessToken: string;
	refreshToken?: string;
	userId?: string;
	yid?: string;
	nickname?: string;
	/** Absolute path of the sqlite store the session was read from. */
	path: string;
}

/** Read the signed-in LobsterAI session (read-only sqlite, short TTL), or undefined. */
export function readLobsteraiSession(configRoot?: string): LobsteraiSession | undefined;
export function hasLobsteraiSession(configRoot?: string): boolean;
export function invalidateCredentialCache(): void;

export function defaultConfigRoot(): string | undefined;
export function platformDefaultConfigRoot(): string | undefined;
export function configRootCandidates(configRoot?: string): string[];
export function sqliteStorePathIn(configRoot: string): string;
export function settingsFilePath(): string;
export function checkinStateFilePath(): string;
export function detectInstalledLobsteraiVersion(candidates?: string[]): string;
export function invalidateInstalledVersionCache(): void;
export const SQLITE_STORE_FILENAME: string;

export interface LobsteraiUpstreamOptions {
	configRoot?: () => string;
	baseUrl?: () => string;
	clientVersion?: () => string;
	timeoutMs?: number;
}

export interface LobsteraiQuotaSnapshot {
	planName: string | null;
	subscriptionStatus: string | null;
	dailyCreditsUsed: number | null;
	freeCreditsRemaining: number | null;
	freeCreditsTotal: number | null;
	freeCreditsUsed: number | null;
	freeCreditsExpiresAt: number | null;
	freeCreditsExpired: boolean;
	hasPaidCredits: boolean;
}

export class LobsteraiUpstream {
	constructor(options?: LobsteraiUpstreamOptions);
	baseUrl(): string;
	listModels(): Promise<LobsteraiModelRow[]>;
	chatCompletion(body: object, options?: { signal?: AbortSignal }): Promise<Response>;
	fetchQuota(): Promise<LobsteraiQuotaSnapshot>;
	activitySlot(): Promise<object>;
	activityContext(activityCode: string, configRevision: number): Promise<object>;
	claimCheckin(activityCode: string, configRevision: number, idempotencyKey: string): Promise<object>;
}

export interface LobsteraiShim {
	ready: Promise<void>;
	token(): string;
	baseUrl(): string;
	baseUrlSync(): string | undefined;
	close(): void;
}

export function createLobsteraiShim(options: {
	upstream: LobsteraiUpstream;
	modelsProvider: () => LobsteraiModelRow[] | undefined;
	quotaProvider?: () => object | undefined;
}): LobsteraiShim;

export function createLobsteraiAdapter(options: {
	baseUrl: () => string;
	modelsProvider: () => LobsteraiModelRow[];
	resolveToken: () => string;
	providerId?: string;
	displayName?: string;
}): { adapter: unknown; provider: unknown; profile: unknown; generation: "legacy" | "modern" };

export interface LobsteraiQuotaView {
	ok: boolean;
	signedIn: boolean;
	plan: LobsteraiQuotaSnapshot | null;
	error: string | null;
	errorKind: string | null;
}

export function createLobsteraiQuota(
	upstream: LobsteraiUpstream,
	configRoot: () => string,
): {
	refresh(options?: { force?: boolean }): Promise<LobsteraiQuotaSnapshot | undefined>;
	snapshot(): LobsteraiQuotaSnapshot | undefined;
	invalidate(): void;
	view(options?: { force?: boolean }): Promise<LobsteraiQuotaView>;
};

export function createLobsteraiDiscovery(upstream: LobsteraiUpstream): {
	refresh(options?: { force?: boolean }): Promise<"server" | "cache" | "fallback">;
	current(): LobsteraiModelRow[];
	describe(): { source: "server" | "cache" | "fallback"; count: number; fetchedAt?: number };
	invalidate(): void;
};

export const LOBSTERAI_QUOTA_PATH: string;
export const LOBSTERAI_CATALOG_PATH: string;
export const LOBSTERAI_STATUS_PATH: string;
export const LOBSTERAI_CHECKIN_PATH: string;
export const LOBSTERAI_SAVE_PATH: string;
export const WRITE_HEADER_NAME: string;
export function registerLobsteraiRoutes(ctx: any, deps: any): () => void;

export const WRITABLE_FIELDS: Set<string>;
export interface LobsteraiStoredSettings {
	enabledModelIds?: string[];
	configRoot?: string;
	baseUrl?: string;
	autoCheckIn?: boolean;
}
export function readStoredSettings(path?: string): LobsteraiStoredSettings;
export function withStoredSettings(config: unknown, path?: string): Required<LobsteraiStoredSettings>;
export function writeStoredSetting(
	field: "enabledModelIds" | "configRoot" | "baseUrl" | "autoCheckIn",
	value: string[] | string | boolean,
	path?: string,
): void;

export const CHECKIN_STATUS: Readonly<Record<string, string>>;
export function localDateKey(now?: Date): string;
export function deviceKeyOf(): string;
export function isDayDone(state: object | undefined, today: string, deviceKey: string): boolean;
export function readCheckinState(path?: string): object | undefined;
export function writeCheckinState(state: object, path?: string): void;

export function createLobsteraiCheckin(options: {
	upstream: LobsteraiUpstream;
	statePath?: string;
	now?: () => Date;
	deviceKey?: () => string;
	autoClaim?: () => boolean;
}): {
	runAttempt(options?: { force?: boolean }): Promise<{ status: string; dayDone: boolean; detail?: string; creditsGranted?: number | null }>;
	view(): object;
	stateFile: string;
};

export function armAutoCheckin(options: {
	checkin: ReturnType<typeof createLobsteraiCheckin>;
	onStateChange?: (claimed: boolean) => void;
	setTimeoutImpl?: Function;
	clearTimeoutImpl?: Function;
}): () => void;

/** The schemastery settings schema the Loader reads. */
export const Config: unknown;
/** The plugin's Cordis name — MUST equal the Loader entry id. */
export const name: "dsh-connect-lobsterai";
/** Required services; webServer/settings are nested injects inside apply. */
export const inject: string[];
export function apply(ctx: any, config?: any): void;
export function settingsNamespaceOf(ctx: any): string;
export function effectiveIds(config: unknown): string[] | undefined;
export function sessionStateOf(configRoot?: string): object;
export const presentationDiag: Record<string, unknown>;
declare const src_default: { name: typeof name; inject: typeof inject; apply: typeof apply };
export default src_default;
