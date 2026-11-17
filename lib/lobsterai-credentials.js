/**
 * The locally signed-in LobsterAI session.
 *
 * LobsterAI's main process persists its auth state into the `kv` table of
 * `lobsterai.sqlite` (its SqliteStore): the `auth_tokens` row holds
 * `{ accessToken, refreshToken }` and the `auth_user` row holds the display
 * profile (`yid` / `nickname` / `id` / `status`). This module READS those
 * rows — nothing more:
 *
 * - READ ONLY. The sqlite connection is opened `readOnly`, so this plugin can
 *   never create, migrate, lock out or corrupt the store; no copy of the
 *   token is ever written anywhere, and the read is cached on a short TTL so
 *   a re-login in LobsterAI is picked up without restarting DSH.
 * - The access token never crosses the loopback shim boundary, a web route,
 *   a log line, or an error message. It travels only in the Authorization
 *   header of the HTTPS request to LobsterAI's own server.
 * - The plugin does NOT refresh tokens: refresh rotation belongs to the
 *   LobsterAI app's own AuthSessionManager. When the access token has
 *   expired the upstream answers 401 and this plugin reports `session_dead`
 *   — opening the LobsterAI desktop app once refreshes it.
 *
 * @module dsh-connect-lobsterai/credentials
 */

import { DatabaseSync } from "node:sqlite";
import { configRootCandidates, sqliteStorePathIn } from "./lobsterai-paths.js";

/** How long one read of the sqlite store stays trusted, in milliseconds. */
const READ_TTL_MS = 10_000;

/** The error class every LobsterAI failure in this plugin carries. */
export class LobsteraiError extends Error {
	/**
	 * @param {string} message human-readable, safe-to-display
	 * @param {"not_signed_in" | "session_dead" | "network" | "upstream" | "client" | "rate_limited"} kind
	 * @param {{ httpStatus?: number, businessCode?: number|string, cause?: unknown }} [meta]
	 */
	constructor(message, kind, meta = {}) {
		super(message);
		this.name = "LobsteraiError";
		this.kind = kind;
		this.httpStatus = meta.httpStatus;
		this.businessCode = meta.businessCode;
		this.cause = meta.cause;
	}
}

let cache = { key: "", at: 0, value: undefined };

/**
 * Read the signed-in session, or return `undefined` when nobody is signed in.
 *
 * The cache key is the candidate list itself, so a settings change to
 * `configRoot` invalidates immediately; the TTL re-reads LobsterAI's store so
 * a fresh login or token rotation is seen within a request or two.
 *
 * @param {string} [configRoot] settings override for the LobsterAI userData dir
 * @returns {{
 *   accessToken: string, refreshToken?: string,
 *   userId?: string, yid?: string, nickname?: string,
 *   path: string,
 * } | undefined}
 */
export function readLobsteraiSession(configRoot = "") {
	const candidates = configRootCandidates(configRoot);
	if (candidates.length === 0) return undefined;
	const key = candidates.join("\u0000");
	const now = Date.now();
	if (cache.key === key && now - cache.at < READ_TTL_MS) return cache.value;

	let value;
	for (const root of candidates) {
		const path = sqliteStorePathIn(root);
		try {
			const db = new DatabaseSync(path, { readOnly: true });
			let tokensRow;
			let userRow;
			try {
				tokensRow = db.prepare("SELECT value FROM kv WHERE key = 'auth_tokens'").get();
				userRow = db.prepare("SELECT value FROM kv WHERE key = 'auth_user'").get();
			} finally {
				db.close();
			}
			const tokens = parseKvValue(tokensRow?.value);
			const accessToken = String(tokens?.accessToken ?? "").trim();
			if (accessToken === "") continue;
			const user = parseKvValue(userRow?.value);
			value = {
				accessToken,
				refreshToken: typeof tokens?.refreshToken === "string" && tokens.refreshToken !== "" ? tokens.refreshToken : undefined,
				userId: readTrimmed(user?.id),
				yid: readTrimmed(user?.yid),
				nickname: readTrimmed(user?.nickname),
				path,
			};
			break;
		} catch {
			// missing store / locked store / corrupt row on this root — try the
			// next candidate; the outcome is the honest not-signed-in state
		}
	}

	cache = { key, at: now, value };
	return value;
}

/** Drop the cached read so the next call hits the store again. */
export function invalidateCredentialCache() {
	cache = { key: "", at: 0, value: undefined };
}

/** Whether some LobsterAI install on this machine has a signed-in session. */
export function hasLobsteraiSession(configRoot = "") {
	return readLobsteraiSession(configRoot) !== undefined;
}

function parseKvValue(raw) {
	if (typeof raw !== "string" || raw === "") return undefined;
	try {
		return JSON.parse(raw);
	} catch {
		return undefined;
	}
}

function readTrimmed(value) {
	const text = String(value ?? "").trim();
	return text === "" ? undefined : text;
}
