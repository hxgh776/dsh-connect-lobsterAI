/**
 * The read-only quota view.
 *
 * Only numbers the LobsterAI server publishes about the SIGNED-IN account
 * travel through here — never the access token, never the user id, never a
 * raw upstream field. The card renders exactly this allow-listed shape.
 *
 * Caching: success 5 min, failure 30 s — the sibling convention. A failed
 * refresh must not hammer the server from a poll loop.
 *
 * @module dsh-connect-lobsterai/quota
 */

import { LobsteraiError } from "./lobsterai-credentials.js";

const SUCCESS_TTL_MS = 5 * 60_000;
const FAILURE_TTL_MS = 30_000;

/** Truncate an upstream message into a route-safe string. */
function safeMessage(error) {
	return String(error?.message ?? "unknown error").slice(0, 200);
}

/**
 * Create the quota service.
 *
 * @param {import("./lobsterai-upstream.js").LobsteraiUpstream} upstream
 * @param {() => string} configRoot live settings getter
 */
export function createLobsteraiQuota(upstream, configRoot) {
	let cache = { at: 0, value: undefined, error: undefined };

	async function refresh({ force = false } = {}) {
		const now = Date.now();
		const ttl = cache.error === undefined ? SUCCESS_TTL_MS : FAILURE_TTL_MS;
		if (!force && cache.value !== undefined && now - cache.at < ttl) return cache.value;

		try {
			const raw = await upstream.fetchQuota();
			cache = { at: now, value: normaliseQuota(raw), error: undefined };
		} catch (error) {
			const kind = error instanceof LobsteraiError ? error.kind : "upstream";
			const snapshot = cache.value;
			// A stale snapshot served with an error marker beats an empty card.
			cache = { at: now, value: snapshot, error: { kind, message: safeMessage(error) } };
		}
		return cache.value;
	}

	/** The cached snapshot synchronously, for the shim's /quota route. */
	function snapshot() {
		return cache.value;
	}

	/** Invalidate so the next read hits the server. */
	function invalidate() {
		cache = { at: 0, value: undefined, error: undefined };
	}

	/**
	 * The route-facing view: allow-listed numbers only, plus a compact state.
	 *
	 * The daily allowance follows the SERVER's own reset cycle; this plugin
	 * does not invent a reset instant the backend never states — the raw
	 * counters are shown as-is.
	 */
	async function view({ force = false } = {}) {
		const quota = await refresh({ force });
		const error = cache.error;
		if (quota === undefined) {
			return {
				ok: false,
				signedIn: error?.kind !== "not_signed_in",
				plan: null,
				error: error?.message ?? "额度尚未就绪",
				errorKind: error?.kind ?? "upstream",
			};
		}
		return {
			ok: error === undefined,
			signedIn: true,
			plan: quota,
			error: error?.message ?? null,
			errorKind: error?.kind ?? null,
		};
	}

	return { refresh, snapshot, invalidate, view };
}

/**
 * Allow-list the raw quota envelope into the numbers the card may show.
 *
 * Verified live field set (2026-11-16): planName, subscriptionStatus,
 * dailyCreditsUsed, freeCreditsRemaining, freeCreditsTotal, freeCreditsUsed,
 * freeCreditsExpiresAt, freeCreditsExpired, hasPaidCredits.
 *
 * @param {object} raw the `/api/user/quota` envelope data
 */
function normaliseQuota(raw) {
	const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
	return {
		planName: typeof raw?.planName === "string" ? raw.planName : null,
		subscriptionStatus: typeof raw?.subscriptionStatus === "string" ? raw.subscriptionStatus : null,
		dailyCreditsUsed: number(raw?.dailyCreditsUsed),
		freeCreditsRemaining: number(raw?.freeCreditsRemaining),
		freeCreditsTotal: number(raw?.freeCreditsTotal),
		freeCreditsUsed: number(raw?.freeCreditsUsed),
		freeCreditsExpiresAt: number(raw?.freeCreditsExpiresAt),
		freeCreditsExpired: raw?.freeCreditsExpired === true,
		hasPaidCredits: raw?.hasPaidCredits === true,
	};
}
