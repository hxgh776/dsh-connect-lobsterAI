/**
 * LobsterAI on-disk locations.
 *
 * LobsterAI (NetEase Youdao desktop, Electron) keeps its per-user state in the
 * Electron `userData` directory, whose location follows the platform default:
 *
 *   win32:  %APPDATA%\LobsterAI\
 *   darwin: ~/Library/Application Support/LobsterAI/
 *   linux:  $XDG_CONFIG_HOME/LobsterAI/  (defaults to ~/.config/LobsterAI)
 *
 * The signed-in session lives in the `kv` table of `lobsterai.sqlite` there —
 * the store the LobsterAI main process itself reads and writes (`SqliteStore`,
 * keys `auth_tokens` / `auth_user`). This plugin only ever READS that file:
 * the session stays owned by LobsterAI, refreshes when the user re-logs-in
 * there, and this plugin holds no copy of it anywhere.
 *
 * @module dsh-connect-lobsterai/paths
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

/** The sqlite store filename the LobsterAI main process persists to. */
export const SQLITE_STORE_FILENAME = "lobsterai.sqlite";

/**
 * Every place the LobsterAI userData directory may sit on this machine, most
 * specific first.
 *
 * 1. the `configRoot` settings field (hand-set in the DSH settings card)
 * 2. the `DSH_LOBSTERAI_USER_DATA` environment variable (CI / headless probes)
 * 3. the platform default Electron userData path
 *
 * A candidate that simply does not exist is still returned (first entries):
 * the credentials reader turns "file missing" into the honest
 * `not_signed_in` state rather than silently falling back to some other
 * install's session.
 *
 * @param {string} [configRoot] settings override
 * @returns {string[]}
 */
export function configRootCandidates(configRoot = "") {
	const candidates = [];
	const explicit = String(configRoot ?? "").trim();
	if (explicit !== "") candidates.push(explicit);
	const env = String(process.env.DSH_LOBSTERAI_USER_DATA ?? "").trim();
	if (env !== "") candidates.push(env);
	const derived = defaultConfigRoot();
	if (derived !== undefined) candidates.push(derived);
	return candidates;
}

/**
 * The platform-default LobsterAI userData directory, or `undefined` when it
 * does not exist on this machine — or when `DSH_LOBSTERAI_NO_DEFAULT_ROOT`
 * is set, which suppresses the discovery fallback entirely (hermetic CI /
 * headless verification on machines that DO have a signed-in install must
 * not accidentally read the real session).
 */
export function defaultConfigRoot() {
	if (String(process.env.DSH_LOBSTERAI_NO_DEFAULT_ROOT ?? "").trim() !== "") return undefined;
	const root = platformDefaultConfigRoot();
	if (root === undefined) return undefined;
	try {
		return existsSync(join(root, SQLITE_STORE_FILENAME)) ? root : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The Electron `app.getPath("userData")` equivalent for LobsterAI on this
 * platform, without needing Electron. Returns `undefined` on unknown
 * platforms rather than guessing.
 */
export function platformDefaultConfigRoot() {
	const home = homedir();
	switch (process.platform) {
		case "win32": {
			const appData = String(process.env.APPDATA ?? "").trim();
			return appData !== "" ? join(appData, "LobsterAI") : undefined;
		}
		case "darwin":
			return join(home, "Library", "Application Support", "LobsterAI");
		case "linux": {
			const xdg = String(process.env.XDG_CONFIG_HOME ?? "").trim();
			return xdg !== "" ? join(xdg, "LobsterAI") : join(home, ".config", "LobsterAI");
		}
		default:
			return undefined;
	}
}

/** The absolute path of the sqlite store a given userData root points at. */
export function sqliteStorePathIn(configRoot) {
	return join(String(configRoot), SQLITE_STORE_FILENAME);
}

/** The installer log the Windows NSIS setup appends to (userData root). */
const INSTALL_LOG_FILENAME = "install-timing.log";

let cachedInstalledVersion = { at: 0, value: undefined };

/**
 * The installed LobsterAI version, when detectable, or a calendar-version
 * fallback for TODAY (`YYYY.M.D`, Asia/Shanghai — the app's own versioning
 * scheme).
 *
 * Why this exists: the activity (check-in) slot endpoint GATES on
 * `clientVersion` — a calendar version answers the daily_check_in slot,
 * while a semantic version (`0.1.0`, `0.0.0`) gets `slotState: "empty"`
 * (verified live 2026-11-16). The plugin therefore never sends its own
 * semver as `clientVersion`; it sends the installed app's version when the
 * Windows installer log records it, else today's calendar version.
 *
 * Detection re-reads at most once per hour (updates rewrite the tail).
 *
 * @param {string[]} [candidates] userData root candidates to probe
 * @returns {string}
 */
export function detectInstalledLobsteraiVersion(candidates = configRootCandidates("")) {
	const now = Date.now();
	if (cachedInstalledVersion.value !== undefined && now - cachedInstalledVersion.at < 3_600_000) {
		return cachedInstalledVersion.value;
	}
	let value;
	for (const root of candidates) {
		try {
			const text = readFileSync(join(String(root), INSTALL_LOG_FILENAME), "utf8");
			const matches = text.match(/installer_version=(\d{4}\.\d{1,2}\.\d{1,2})/g);
			if (matches !== null && matches.length > 0) {
				const last = matches[matches.length - 1];
				value = last.slice("installer_version=".length);
				break;
			}
		} catch {
			// no installer log on this root (macOS/Linux or exotic install)
		}
	}
	if (value === undefined) {
		// Calendar-version fallback: today under Asia/Shanghai, the app's own
		// scheme. Verified live to pass the slot gate.
		const parts = new Intl.DateTimeFormat("en-CA", {
			timeZone: "Asia/Shanghai",
			year: "numeric",
			month: "numeric",
			day: "numeric",
		}).formatToParts(new Date());
		const get = (type) => parts.find((part) => part.type === type)?.value ?? "";
		const year = get("year");
		const month = String(Number(get("month")));
		const day = String(Number(get("day")));
		value = `${year}.${month}.${day}`;
	}
	cachedInstalledVersion = { at: now, value };
	return value;
}

/** Drop the cached installed-version read (tests). */
export function invalidateInstalledVersionCache() {
	cachedInstalledVersion = { at: 0, value: undefined };
}

/** The plugin's own settings file — the same convention the sibling plugins use. */
export function settingsFilePath() {
	const override = String(process.env.DSH_LOBSTERAI_SETTINGS_FILE ?? "").trim();
	if (override !== "") return override;
	return join(homedir(), ".dsh", "dsh-connect-lobsterai.settings.json");
}

/** The auto check-in state file (per-device, per-day progress). */
export function checkinStateFilePath() {
	const override = String(process.env.DSH_LOBSTERAI_CHECKIN_STATE_FILE ?? "").trim();
	if (override !== "") return override;
	return join(homedir(), ".dsh", "dsh-connect-lobsterai.checkin.json");
}
