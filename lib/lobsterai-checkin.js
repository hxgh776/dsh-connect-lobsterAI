/**
 * The daily auto check-in service (每日积分礼 / daily_check_in activity).
 *
 * Semantics, aligned with the dsh-connect-trae sibling's documented behavior:
 *
 * - DEFAULT OFF. The service only arms when the user ticks 自动签到 in the
 *   plugin card; the toggle is its own setting, independent of the model
 *   picker's enabled-ids selection (the sibling's "自动挑号" equivalent).
 * - PERSONAL ACCOUNTS ONLY. When the signed-in account resolves to an
 *   enterprise subscription, the service skips without claiming. If the
 *   account changes afterwards, the skip is re-evaluated.
 * - ONCE PER DEVICE PER DAY. The "claimed today" mark is keyed by THIS
 *   DEVICE (a stable per-machine key), never by account — switching
 *   LobsterAI accounts mid-day does not reset the day's quota or re-claim.
 * - RESTART KEEPS THE DAY'S PROGRESS. The mark persists in
 *   `~/.dsh/dsh-connect-lobsterai.checkin.json`; a DSH restart re-reads it
 *   and does not claim again on a claimed day.
 * - FAILED ATTEMPTS RETRY. Network/5xx failures and login-required states
 *   re-arm a bounded backoff within the same day; a fresh DSH start resumes.
 * - UPSTREAM "ALREADY CLAIMED" IS A SUCCESS. The server's own
 *   `AlreadyClaimed` code (51104) AND the trae-sibling's 9095 code are both
 *   treated as "今日已领取" and close the day.
 *
 * The claim itself is the ONLY consuming call this plugin can make: one
 * `POST /api/client-activities/<code>/actions/check_in` with an
 * `daily-check-in-<uuid>` idempotency key, exactly the shape the desktop app
 * sends.
 *
 * @module dsh-connect-lobsterai/checkin
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { hostname, userInfo } from "node:os";
import { checkinStateFilePath } from "./lobsterai-paths.js";
import { LobsteraiError } from "./lobsterai-credentials.js";
import {
	ACTIVITY_ACTION_CHECK_IN,
	ACTIVITY_ERROR,
	ACTIVITY_TYPE_DAILY_CHECK_IN,
	ALREADY_CLAIMED_CODES,
	createIdempotencyKey,
} from "./lobsterai-upstream.js";

/**
 * The persisted statuses. `claimed` and `already` close the day; every other
 * status is retryable (except `skipped_enterprise`, which is terminal for the
 * day for the SAME account and re-evaluated on an account change).
 */
export const CHECKIN_STATUS = {
	/** Claim POST answered code 0 — the day's gift is in the account. */
	Claimed: "claimed",
	/** Upstream said already-claimed (51104) or trae-style 9095. */
	Already: "already",
	/** Context said `claimedToday` before any claim POST of ours. */
	AlreadyFromContext: "already",
	/** No daily_check_in activity on the server — nothing to claim today. */
	NotActive: "not_active",
	/** Enterprise account — personal accounts only, per the contract. */
	SkippedEnterprise: "skipped_enterprise",
	/** Not signed in — retry once a session appears. */
	NotSignedIn: "not_signed_in",
	/** Server demands login (51102) or `authenticated: false`. */
	LoginRequired: "login_required",
	/** Network/upstream failure — retry with backoff. */
	Failed: "failed",
};

const DAY_DONE_STATUSES = new Set([CHECKIN_STATUS.Claimed, CHECKIN_STATUS.Already]);

/** Retry backoff (ms) after a failed attempt within the same day. */
const RETRY_DELAYS_MS = [5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000, 60 * 60_000, 60 * 60_000];
/** First attempt after the plugin settles (shim listening, discovery warm). */
const FIRST_ATTEMPT_DELAY_MS = 15_000;

/** Local-time `YYYY-MM-DD` — the day boundary the service counts. */
export function localDateKey(now = new Date()) {
	const year = now.getFullYear();
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

/**
 * A stable per-machine key (NOT per-account): hostname + platform + OS user,
 * hashed. Restart-stable; switching LobsterAI accounts does not change it.
 */
export function deviceKeyOf() {
	const parts = [hostname(), process.platform, process.arch];
	try {
		parts.push(userInfo().username);
	} catch {}
	const hash = createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 16);
	return `dev-${hash}`;
}

/**
 * Whether the persisted state closes the current day for this device.
 *
 * @param {object | undefined} state persisted state
 * @param {string} today local date key
 * @param {string} deviceKey stable device key
 */
export function isDayDone(state, today, deviceKey) {
	return state !== undefined
		&& state.date === today
		&& state.deviceKey === deviceKey
		&& DAY_DONE_STATUSES.has(state.status);
}

/**
 * Read the persisted check-in state, or `undefined` when absent/unusable.
 *
 * @param {string} [path]
 */
export function readCheckinState(path = checkinStateFilePath()) {
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8"));
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
		return parsed;
	} catch {
		return undefined;
	}
}

/**
 * Persist the check-in state atomically (write-temp-then-rename).
 *
 * @param {object} state
 * @param {string} [path]
 */
export function writeCheckinState(state, path = checkinStateFilePath()) {
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid.toString()}.tmp`;
	try {
		writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
		renameSync(temp, path);
	} catch (error) {
		try { unlinkSync(temp); } catch {}
		throw error;
	}
}

/**
 * Create the check-in service.
 *
 * @param {object} options
 * @param {import("./lobsterai-upstream.js").LobsteraiUpstream} options.upstream
 * @param {string} [options.statePath] persisted state file
 * @param {() => Date} [options.now] injectable clock
 * @param {() => string} [options.deviceKey] injectable device key
 * @param {() => boolean} [options.autoClaim] whether claiming is allowed at all
 *   (settings toggle); when false, `runAttempt` reports the day as skipped
 *   WITHOUT any claim POST — this is the default-off contract.
 */
export function createLobsteraiCheckin({ upstream, statePath = checkinStateFilePath(), now = () => new Date(), deviceKey = deviceKeyOf, autoClaim = () => true }) {
	const stateFile = statePath;

	function today() {
		return localDateKey(now());
	}

	function device() {
		return deviceKey();
	}

	function persist(mutate) {
		const current = readCheckinState(stateFile) ?? {};
		const next = {
			date: today(),
			deviceKey: device(),
			attempts: 0,
			status: "unknown",
			lastError: null,
			creditsGranted: null,
			rewardCredits: null,
			claimedCredits: null,
			activityCode: null,
			accountKey: null,
			lastAttemptAt: Date.now(),
			lastSuccessAt: null,
			...current,
		};
		mutate(next);
		next.lastAttemptAt = Date.now();
		writeCheckinState(next, stateFile);
		return next;
	}

	/** The route-facing view (allow-listed, no secrets). */
	function view() {
		const state = readCheckinState(stateFile);
		const todayKey = today();
		const device = deviceKey();
		return {
			date: todayKey,
			deviceKey: device,
			enabled: autoClaim() === true,
			dayDone: isDayDone(state, todayKey, device),
			status: state?.date === todayKey && state?.deviceKey === device ? state.status ?? null : null,
			statusForDay: state?.date === todayKey ? state.status ?? null : null,
			creditsGranted: state?.date === todayKey ? state.creditsGranted ?? null : null,
			rewardCredits: state?.date === todayKey ? state.rewardCredits ?? null : null,
			attempts: state?.date === todayKey ? state.attempts ?? 0 : 0,
			lastError: state?.date === todayKey ? state.lastError ?? null : null,
			lastAttemptAt: state?.date === todayKey ? state.lastAttemptAt ?? null : null,
			lastSuccessAt: state?.lastSuccessAt ?? null,
		};
	}

	/**
	 * Run ONE attempt end-to-end and persist the outcome.
	 *
	 * @param {{ force?: boolean }} [options] `force` bypasses the day-done
	 *   gate (the card's 立即签到 button); the server's own rules still apply.
	 * @returns {Promise<{ status: string, dayDone: boolean, detail?: string, creditsGranted?: number | null }>}
	 */
	async function runAttempt({ force = false } = {}) {
		const todayKey = today();
		const device = deviceKey();
		const state = readCheckinState(stateFile);

		if (!force && isDayDone(state, todayKey, device)) {
			return { status: state.status, dayDone: true, detail: "今日已完成（本设备）", creditsGranted: state.creditsGranted ?? null };
		}

		const attempts = state?.date === todayKey && state?.deviceKey === device ? Number(state.attempts) || 0 : 0;

		// 1. Session — nothing to do without the local sign-in.
		let session;
		try {
			session = upstream.requireSession();
		} catch (error) {
			const next = persist((draft) => {
				draft.status = CHECKIN_STATUS.NotSignedIn;
				draft.lastError = String(error?.message ?? "").slice(0, 200);
				draft.attempts = attempts + 1;
			});
			return { status: next.status, dayDone: false, detail: next.lastError };
		}
		const accountKey = session.userId ?? session.yid ?? null;

		// An enterprise-skip recorded for a DIFFERENT account must not stand:
		// the new account may be a personal one.
		const enterpriseSkipStale = state?.status === CHECKIN_STATUS.SkippedEnterprise
			&& state?.date === todayKey
			&& typeof state?.accountKey === "string"
			&& accountKey !== null
			&& state.accountKey !== accountKey;

		if (!force && !enterpriseSkipStale && state?.status === CHECKIN_STATUS.SkippedEnterprise && state?.date === todayKey && state?.deviceKey === device) {
			return { status: state.status, dayDone: false, detail: "企业账号不参与签到（仅个人账号）" };
		}

		try {
			// 2. Quota — the cheapest authenticated call; doubles as the
			// personal-account gate.
			const quota = await upstream.fetchQuota();
			if (quota?.subscriptionStatus === "enterprise") {
				const next = persist((draft) => {
					draft.status = CHECKIN_STATUS.SkippedEnterprise;
					draft.lastError = null;
					draft.accountKey = accountKey;
					draft.attempts = attempts + 1;
				});
				return { status: next.status, dayDone: false, detail: "企业账号不参与签到（仅个人账号）" };
			}

			// 3. Slot — is a daily check-in campaign running at all?
			const slot = await upstream.activitySlot();
			const activity = slot?.activity;
			if (slot?.slotState !== "available" || activity?.activityType !== ACTIVITY_TYPE_DAILY_CHECK_IN) {
				const next = persist((draft) => {
					draft.status = CHECKIN_STATUS.NotActive;
					draft.lastError = null;
					draft.accountKey = accountKey;
					draft.attempts = attempts + 1;
				});
				return { status: next.status, dayDone: true, detail: "今日没有可参与的每日签到活动" };
			}
			const activityCode = String(activity.activityCode);
			const configRevision = Number(activity.configRevision);

			// 4. Context — the server's own view of today.
			let context = await fetchContextWithRevisionRetry(activityCode, configRevision);
			if (context?.authenticated === false) {
				const next = persist((draft) => {
					draft.status = CHECKIN_STATUS.LoginRequired;
					draft.lastError = "服务端要求登录（context.authenticated = false）";
					draft.accountKey = accountKey;
					draft.attempts = attempts + 1;
				});
				return { status: next.status, dayDone: false, detail: next.lastError };
			}
			if (context?.state?.claimedToday === true) {
				const next = persist((draft) => {
					draft.status = CHECKIN_STATUS.Already;
					draft.lastError = null;
					draft.accountKey = accountKey;
					draft.rewardCredits = Number(context?.state?.rewardCredits) || null;
					draft.claimedCredits = Number(context?.state?.claimedCredits) || null;
					draft.activityCode = activityCode;
					draft.attempts = attempts + 1;
					if (draft.lastSuccessAt === null) draft.lastSuccessAt = Date.now();
				});
				return { status: next.status, dayDone: true, detail: "今日已领取（服务端状态）", creditsGranted: next.claimedCredits };
			}

			// 5. Claim — the single consuming call, only when the server
			// advertises the check_in action for this account.
			if (!Array.isArray(context?.actions) || !context.actions.includes(ACTIVITY_ACTION_CHECK_IN)) {
				const next = persist((draft) => {
					draft.status = CHECKIN_STATUS.Failed;
					draft.lastError = "服务端未开放 check_in 动作（活动不可领取）";
					draft.accountKey = accountKey;
					draft.attempts = attempts + 1;
				});
				return { status: next.status, dayDone: false, detail: next.lastError };
			}

			const claim = await upstream.claimCheckin(activityCode, Number(context.configRevision ?? configRevision), createIdempotencyKey());
			const creditsGranted = Number(claim?.result?.creditsGranted);
			const next = persist((draft) => {
				draft.status = CHECKIN_STATUS.Claimed;
				draft.lastError = null;
				draft.accountKey = accountKey;
				draft.activityCode = activityCode;
				draft.creditsGranted = Number.isFinite(creditsGranted) && creditsGranted > 0 ? creditsGranted : null;
				draft.rewardCredits = Number(claim?.context?.state?.rewardCredits) || null;
				draft.claimedCredits = Number(claim?.context?.state?.claimedCredits) || null;
				draft.attempts = attempts + 1;
				draft.lastSuccessAt = Date.now();
			});
			return { status: next.status, dayDone: true, detail: `签到成功（+${next.creditsGranted ?? "?"} 积分）`, creditsGranted: next.creditsGranted };
		} catch (error) {
			const businessCode = error instanceof LobsteraiError ? error.businessCode : undefined;
			const kind = error instanceof LobsteraiError ? error.kind : "upstream";

			// "Already claimed today" is a SUCCESS for this service — both the
			// server's own 51104 and the trae-sibling's 9095.
			if (businessCode !== undefined && ALREADY_CLAIMED_CODES.has(Number(businessCode))) {
				const next = persist((draft) => {
					draft.status = CHECKIN_STATUS.Already;
					draft.lastError = null;
					draft.accountKey = accountKey;
					draft.attempts = attempts + 1;
					if (draft.lastSuccessAt === null) draft.lastSuccessAt = Date.now();
				});
				return { status: next.status, dayDone: true, detail: `今日已领取（上游码 ${businessCode}）` };
			}

			// A stale revision: refetch slot+context once and stop — the next
			// attempt (or a forced one) picks up the new revision.
			if (Number(businessCode) === ACTIVITY_ERROR.RevisionMismatch) {
				const next = persist((draft) => {
					draft.status = CHECKIN_STATUS.Failed;
					draft.lastError = "活动配置已更新（51106），下次尝试使用新版本";
					draft.accountKey = accountKey;
					draft.attempts = attempts + 1;
				});
				return { status: next.status, dayDone: false, detail: next.lastError };
			}

			const message = String(error?.message ?? "").slice(0, 200);
			const status = kind === "session_dead" ? CHECKIN_STATUS.LoginRequired : CHECKIN_STATUS.Failed;
			const next = persist((draft) => {
				draft.status = status;
				draft.lastError = message;
				draft.accountKey = accountKey;
				draft.attempts = attempts + 1;
			});
			return { status: next.status, dayDone: false, detail: message };
		}
	}

	/** Fetch the context, following one RevisionMismatch with a fresh slot read. */
	async function fetchContextWithRevisionRetry(activityCode, configRevision) {
		try {
			return await upstream.activityContext(activityCode, configRevision);
		} catch (error) {
			if (Number(error?.businessCode) !== ACTIVITY_ERROR.RevisionMismatch) throw error;
		}
		const slot = await upstream.activitySlot();
		const activity = slot?.activity;
		if (activity?.activityType !== ACTIVITY_TYPE_DAILY_CHECK_IN) {
			throw new LobsteraiError("活动配置已更新且活动不再可用", "upstream", { businessCode: ACTIVITY_ERROR.NotActive });
		}
		return upstream.activityContext(String(activity.activityCode), Number(activity.configRevision));
	}

	return { runAttempt, view, stateFile };
}

/**
 * Arm the auto check-in scheduler: one attempt after the plugin settles,
 * then a bounded backoff chain on retryable outcomes. Every timer hangs off
 * the returned disposer — unloading the plugin cancels everything.
 *
 * Nothing here runs unless the settings toggle is ON: `armAutoCheckin` is
 * only called from `apply()` when `current.autoCheckIn === true`.
 *
 * @param {object} options
 * @param {ReturnType<typeof createLobsteraiCheckin>} options.checkin
 * @param {(enabled: boolean) => void} [options.onStateChange] notified when the run outcome lands
 * @param {Function} [options.setTimeoutImpl] injectable timer for tests
 * @param {Function} [options.clearTimeoutImpl] injectable timer for tests
 */
export function armAutoCheckin({ checkin, onStateChange, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout }) {
	let timer = undefined;
	let disposed = false;
	let retryIndex = 0;

	const schedule = (delay) => {
		if (disposed) return;
		timer = setTimeoutImpl(() => {
			timer = undefined;
			void tick();
		}, delay);
	};

	async function tick() {
		if (disposed) return;
		let outcome;
		try {
			outcome = await checkin.runAttempt();
		} catch {
			outcome = { status: CHECKIN_STATUS.Failed, dayDone: false, detail: "scheduler attempt crashed" };
		}
		try {
			onStateChange?.(outcome.status === CHECKIN_STATUS.Claimed);
		} catch {}
		if (disposed) return;
		if (outcome.dayDone) return;
		const delay = RETRY_DELAYS_MS[Math.min(retryIndex, RETRY_DELAYS_MS.length - 1)];
		retryIndex += 1;
		schedule(delay);
	}

	schedule(FIRST_ATTEMPT_DELAY_MS);

	return () => {
		disposed = true;
		if (timer !== undefined) {
			clearTimeoutImpl(timer);
			timer = undefined;
		}
	};
}
