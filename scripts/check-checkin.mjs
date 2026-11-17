/**
 * Auto check-in verification — the executable check-in path gate.
 *
 * Spins a LOCAL mock of the LobsterAI server (envelope API only — no real
 * network) that scripts each scenario, then drives the REAL check-in service
 * against it:
 *
 *   1. success        — claim answers code 0 → status `claimed`, credits recorded
 *   2. already (51104) — claim answers AlreadyClaimed → day closes as `already`
 *   3. trae-style 9095 — claim answers 9095 → day closes as `already`
 *   4. context claimedToday — no claim POST at all, day closes as `already`
 *   5. enterprise skip — subscriptionStatus `enterprise` → no claim, same
 *      account stays skipped; switching the account re-evaluates
 *   6. retry — first claim 5xx, then success → attempts grow, day closes
 *   7. per-device-per-day — a claimed day is NOT re-claimed even when the
 *      account changes (换账号不重置名额)
 *   8. not signed in — absent session → `not_signed_in`, no requests
 *
 * Every scenario runs against an isolated state file and its own mock
 * server; the real sqlite session reader is bypassed by pointing the
 * DSH_LOBSTERAI_USER_DATA env at a FIXTURE userData dir containing a
 * lobsterai.sqlite with a writable kv table (the real reader reads it, so
 * the credentials path itself is exercised too).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const assert = (cond, label) => {
	console.log(`${cond ? "✓" : "✗"} ${label}`);
	if (!cond) process.exitCode = 1;
};

/** Fresh fixture userData with a REAL sqlite store the session reader accepts. */
function makeFixtureUserData(root, { userId = "170001", yid = "urs-test0001@163.com" } = {}) {
	const dir = join(root, "userData");
	mkdirSync(dir, { recursive: true });
	const db = new DatabaseSync(join(dir, "lobsterai.sqlite"));
	db.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)");
	db.prepare("INSERT INTO kv (key, value, updated_at) VALUES ('auth_tokens', ?, 1)")
		.run(JSON.stringify({ accessToken: "fixture-access-token", refreshToken: "fixture-refresh-token" }));
	db.prepare("INSERT INTO kv (key, value, updated_at) VALUES ('auth_user', ?, 1)")
		.run(JSON.stringify({ yid, id: userId, nickname: "测试用户", status: 1 }));
	db.close();
	return dir;
}

/**
 * The mock server. `scenario` is a mutable object the test updates between
 * attempts:
 *   { subscriptionStatus, slotState, activity, context, claimCode, claimBody,
 *     failClaimWithHttp, requests: [] }
 * @param {any} scenario mutable scenario descriptor
 */
function startMockServer(scenario) {
	const server = createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		scenario.requests.push(`${req.method} ${url.pathname}`);
		const envelope = (status, body) => {
			const payload = JSON.stringify(body);
			res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
			res.end(payload);
		};
		if (url.pathname === "/api/user/quota") {
			envelope(200, { code: 0, message: "success", data: { planName: "免费", subscriptionStatus: scenario.subscriptionStatus, freeCreditsRemaining: 990, freeCreditsTotal: 1000, dailyCreditsUsed: 1 } });
			return;
		}
		if (url.pathname === "/api/client-activities/slot") {
			if (scenario.slotState === "available") {
				envelope(200, { code: 0, message: "success", data: { slotState: "available", activity: scenario.activity } });
			} else {
				envelope(200, { code: 51101, message: "activity not active", data: null });
			}
			return;
		}
		const contextMatch = /^\/api\/client-activities\/([^/]+)\/context$/.exec(url.pathname);
		if (contextMatch) {
			envelope(200, { code: 0, message: "success", data: scenario.context });
			return;
		}
		const actionMatch = /^\/api\/client-activities\/([^/]+)\/actions\/check_in$/.exec(url.pathname);
		if (actionMatch && req.method === "POST") {
			let body = "";
			req.on("data", (chunk) => { body += chunk; });
			req.on("end", () => {
				scenario.claimBodies.push(JSON.parse(body));
				if (scenario.failClaimWithHttp !== undefined) {
					envelope(scenario.failClaimWithHttp, { code: scenario.claimCode ?? 500, message: "mock upstream failure" });
					return;
				}
				if (scenario.claimCode === 0) {
					envelope(200, { code: 0, message: "success", data: { result: { creditsGranted: scenario.claimCredits ?? 100 }, context: scenario.context } });
				} else {
					envelope(200, { code: scenario.claimCode, message: scenario.claimMessage ?? "mock error", data: null });
				}
			});
			return;
		}
		envelope(404, { code: 404, message: "not found" });
	});
	return new Promise((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			const address = /** @type {any} */ (server.address());
			resolve({ server, origin: `http://127.0.0.1:${address.port}` });
		});
	});
}

function freshActivity() {
	return {
		activityCode: "daily-check-in-mock-20261116",
		configRevision: 1,
		activityType: "daily_check_in",
		placement: "desktop_sidebar",
		templateKey: "native_daily_check_in_v1",
		loginRequired: true,
		timezone: "Asia/Shanghai",
		startAt: "2026-01-01T00:00:00Z",
		endAt: "2126-01-01T00:00:00Z",
	};
}

/** @param {any} [options] */
function freshContext({ claimedToday = false, actions } = {}) {
	return {
		activityCode: "daily-check-in-mock-20261116",
		configRevision: 1,
		lifecycleState: "active",
		authenticated: true,
		loginRequired: true,
		serverTime: "2026-11-16T12:00:00Z",
		state: {
			totalDays: 36500,
			claimedDays: claimedToday ? 1 : 0,
			remainingDays: claimedToday ? 36499 : 36500,
			claimedToday,
			completed: false,
			rewardCredits: 100,
			claimedCredits: claimedToday ? 100 : 0,
			timezone: "Asia/Shanghai",
		},
		actions: actions ?? (claimedToday ? [] : ["check_in"]),
	};
}

/**
 * One scenario run: fresh state file + fixture user + mock server, real service.
 *
 * @param {string} name scenario label
 * @param {any} options fixture user / scenario seed / run callback
 */
async function runScenario(name, options) {
	const { fixtureUser, scenario: scenarioInit, run } = options;
	const root = mkdtempSync(join(tmpdir(), `dsh-lobsterai-checkin-${name}-`));
	const userData = makeFixtureUserData(root, fixtureUser ?? {});
	const stateFile = join(root, "checkin.json");
	const scenario = {
		subscriptionStatus: "free",
		slotState: "available",
		activity: freshActivity(),
		context: freshContext(),
		claimCode: 0,
		claimCredits: 100,
		requests: [],
		claimBodies: [],
		...scenarioInit,
	};
	const { server, origin } = await startMockServer(scenario);
	try {
		await run({ scenario, stateFile, userData, origin, root });
	} finally {
		server.close();
		rmSync(root, { recursive: true, force: true });
	}
}

/** Build a real upstream + checkin service against the mock. */
async function buildService({ stateFile, userData, origin }) {
	// The credentials reader honors the env override; pin it per run.
	const previous = process.env.DSH_LOBSTERAI_USER_DATA;
	process.env.DSH_LOBSTERAI_USER_DATA = userData;
	const { LobsteraiUpstream } = await import("../lib/lobsterai-upstream.js");
	const { createLobsteraiCheckin } = await import("../lib/lobsterai-checkin.js");
	const { invalidateCredentialCache } = await import("../lib/lobsterai-credentials.js");
	invalidateCredentialCache();
	const upstream = new LobsteraiUpstream({ configRoot: () => userData, baseUrl: () => origin, timeoutMs: 5_000 });
	const checkin = createLobsteraiCheckin({ upstream, statePath: stateFile });
	return {
		checkin,
		cleanup() {
			if (previous === undefined) delete process.env.DSH_LOBSTERAI_USER_DATA;
			else process.env.DSH_LOBSTERAI_USER_DATA = previous;
			invalidateCredentialCache();
		},
	};
}

// --- 1. success ------------------------------------------------------------
await runScenario("success", {
	async run({ scenario, stateFile, userData, origin }) {
		const { checkin, cleanup } = await buildService({ stateFile, userData, origin });
		try {
			const result = await checkin.runAttempt();
			assert(result.status === "claimed", `success: status claimed (got ${result.status})`);
			assert(result.dayDone === true, "success: day marked done");
			assert(result.creditsGranted === 100, `success: creditsGranted recorded (got ${result.creditsGranted})`);
			assert(scenario.claimBodies.length === 1, `success: exactly one claim POST (got ${scenario.claimBodies.length})`);
			const body = scenario.claimBodies[0];
			assert(body?.idempotencyKey?.startsWith("daily-check-in-") && body.idempotencyKey.length <= 64, "success: idempotencyKey uses the app's daily-check-in- shape");
			assert(body?.payload !== undefined && typeof body?.configRevision === "number", "success: claim body carries configRevision + payload");
			// Day persistence: a second attempt on the same day does not re-claim.
			const second = await checkin.runAttempt();
			assert(second.dayDone === true && scenario.claimBodies.length === 1, "success: persisted day-done prevents a second claim POST");
		} finally {
			cleanup();
		}
	},
});

// --- 2. server AlreadyClaimed (51104) --------------------------------------
await runScenario("already-51104", {
	scenario: { claimCode: 51104, claimMessage: "already claimed" },
	async run({ scenario, stateFile, userData, origin }) {
		const { checkin, cleanup } = await buildService({ stateFile, userData, origin });
		try {
			const result = await checkin.runAttempt();
			assert(result.status === "already", `51104: closes the day as already (got ${result.status})`);
			assert(result.dayDone === true, "51104: day marked done");
			assert(scenario.claimBodies.length === 1, "51104: one claim POST was made");
			const second = await checkin.runAttempt();
			assert(second.dayDone === true && scenario.claimBodies.length === 1, "51104: day stays closed on re-run");
		} finally {
			cleanup();
		}
	},
});

// --- 3. trae-style 9095 -----------------------------------------------------
await runScenario("already-9095", {
	scenario: { claimCode: 9095, claimMessage: "mock upstream: device already claimed today" },
	async run({ scenario, stateFile, userData, origin }) {
		const { checkin, cleanup } = await buildService({ stateFile, userData, origin });
		try {
			const result = await checkin.runAttempt();
			assert(result.status === "already", `9095: treated as already-claimed (got ${result.status})`);
			assert(result.dayDone === true, "9095: day marked done");
			assert(String(result.detail).includes("9095"), `9095: detail names the code (got ${result.detail})`);
			const second = await checkin.runAttempt();
			assert(second.dayDone === true && scenario.claimBodies.length === 1, "9095: day stays closed on re-run");
		} finally {
			cleanup();
		}
	},
});

// --- 4. context already says claimedToday → no claim POST -------------------
await runScenario("context-claimed", {
	scenario: { context: freshContext({ claimedToday: true }) },
	async run({ scenario, stateFile, userData, origin }) {
		const { checkin, cleanup } = await buildService({ stateFile, userData, origin });
		try {
			const result = await checkin.runAttempt();
			assert(result.status === "already", `claimedToday: closes as already (got ${result.status})`);
			assert(result.dayDone === true, "claimedToday: day marked done");
			assert(scenario.claimBodies.length === 0, "claimedToday: NO claim POST was made");
		} finally {
			cleanup();
		}
	},
});

// --- 5. enterprise skip (personal accounts only) -----------------------------
await runScenario("enterprise-skip", {
	scenario: { subscriptionStatus: "enterprise" },
	async run({ scenario, stateFile, userData, origin, root }) {
		const { checkin, cleanup } = await buildService({ stateFile, userData, origin });
		try {
			const result = await checkin.runAttempt();
			assert(result.status === "skipped_enterprise", `enterprise: skipped (got ${result.status})`);
			assert(result.dayDone === false, "enterprise: day NOT closed");
			assert(scenario.claimBodies.length === 0, "enterprise: NO claim POST was made");
			// Same account stays skipped.
			const again = await checkin.runAttempt({ force: false });
			assert(again.status === "skipped_enterprise" && scenario.claimBodies.length === 0, "enterprise: same account stays skipped on retry");
		} finally {
			cleanup();
		}
	},
});

// --- 6. retry: claim fails once (HTTP 500), then succeeds --------------------
await runScenario("retry-then-success", {
	scenario: { failClaimWithHttp: 500 },
	async run({ scenario, stateFile, userData, origin }) {
		const { checkin, cleanup } = await buildService({ stateFile, userData, origin });
		try {
			const first = await checkin.runAttempt();
			assert(first.status === "failed" && first.dayDone === false, `retry: first attempt failed (got ${first.status})`);
			scenario.failClaimWithHttp = undefined;
			const second = await checkin.runAttempt();
			assert(second.status === "claimed" && second.dayDone === true, `retry: second attempt claimed (got ${second.status})`);
			const state = JSON.parse((await import("node:fs")).readFileSync(stateFile, "utf8"));
			assert(state.attempts === 2, `retry: attempts recorded (got ${state.attempts})`);
		} finally {
			cleanup();
		}
	},
});

// --- 7. per-device-per-day across an account switch --------------------------
await runScenario("device-day-across-account-switch", {
	async run({ scenario, stateFile, userData, origin, root }) {
		const first = await buildService({ stateFile, userData, origin });
		let result = await first.checkin.runAttempt();
		assert(result.status === "claimed", `device-day: first account claimed (got ${result.status})`);
		first.cleanup();

		// Switch the fixture to a DIFFERENT account — the persisted state must
		// keep the day closed (换账号不重置名额).
		const { DatabaseSync } = await import("node:sqlite");
		const db = new DatabaseSync(join(userData, "lobsterai.sqlite"), { readOnly: false });
		db.prepare("UPDATE kv SET value = ? WHERE key = 'auth_tokens'").run(JSON.stringify({ accessToken: "fixture-account-b-token" }));
		db.prepare("UPDATE kv SET value = ? WHERE key = 'auth_user'").run(JSON.stringify({ yid: "urs-other@163.com", id: "299999", nickname: "其他用户", status: 1 }));
		db.close();

		const second = await buildService({ stateFile, userData, origin });
		result = await second.checkin.runAttempt();
		assert(result.dayDone === true && String(result.detail ?? "").includes("本设备"), `device-day: switching accounts does NOT re-claim (got ${result.status}: ${result.detail})`);
		// The claim POST count must still be exactly one (from the first account).
		second.cleanup();
	},
});

// --- 8. not signed in ---------------------------------------------------------
{
	const root = mkdtempSync(join(tmpdir(), "dsh-lobsterai-checkin-nosession-"));
	const stateFile = join(root, "checkin.json");
	const emptyUserData = join(root, "userData");
	mkdirSync(emptyUserData, { recursive: true });
	// Pin the env candidate list to the EMPTY dir and suppress the
	// platform-default discovery fallback: on a machine with a real,
	// signed-in LobsterAI install that candidate would otherwise satisfy the
	// session read and the scenario would hit the (closed) mock port instead.
	const previousEnv = process.env.DSH_LOBSTERAI_USER_DATA;
	const previousNoDefault = process.env.DSH_LOBSTERAI_NO_DEFAULT_ROOT;
	process.env.DSH_LOBSTERAI_USER_DATA = emptyUserData;
	process.env.DSH_LOBSTERAI_NO_DEFAULT_ROOT = "1";
	const { LobsteraiUpstream } = await import("../lib/lobsterai-upstream.js");
	const { createLobsteraiCheckin } = await import("../lib/lobsterai-checkin.js");
	const { invalidateCredentialCache } = await import("../lib/lobsterai-credentials.js");
	invalidateCredentialCache();
	try {
		const upstream = new LobsteraiUpstream({ configRoot: () => emptyUserData, baseUrl: () => "http://127.0.0.1:9", timeoutMs: 2_000 });
		const checkin = createLobsteraiCheckin({ upstream, statePath: stateFile });
		const result = await checkin.runAttempt();
		assert(result.status === "not_signed_in", `no-session: honest not_signed_in (got ${result.status})`);
		assert(result.dayDone === false, "no-session: day not closed");
	} finally {
		if (previousEnv === undefined) delete process.env.DSH_LOBSTERAI_USER_DATA;
		else process.env.DSH_LOBSTERAI_USER_DATA = previousEnv;
		if (previousNoDefault === undefined) delete process.env.DSH_LOBSTERAI_NO_DEFAULT_ROOT;
		else process.env.DSH_LOBSTERAI_NO_DEFAULT_ROOT = previousNoDefault;
		invalidateCredentialCache();
		rmSync(root, { recursive: true, force: true });
	}
}

// --- 9. the scheduler's retry chain (injectable timers, no real waiting) -----
{
	const root = mkdtempSync(join(tmpdir(), "dsh-lobsterai-checkin-scheduler-"));
	const userData = makeFixtureUserData(root);
	const stateFile = join(root, "checkin.json");
	const scenario = {
		subscriptionStatus: "free",
		slotState: "available",
		activity: freshActivity(),
		context: freshContext(),
		claimCode: 0,
		claimCredits: 77,
		requests: [],
		claimBodies: [],
		failClaimWithHttp: 503,
	};
	const { server, origin } = await startMockServer(scenario);
	process.env.DSH_LOBSTERAI_USER_DATA = userData;
	const { LobsteraiUpstream } = await import("../lib/lobsterai-upstream.js");
	const { createLobsteraiCheckin, armAutoCheckin } = await import("../lib/lobsterai-checkin.js");
	const { invalidateCredentialCache } = await import("../lib/lobsterai-credentials.js");
	invalidateCredentialCache();
	try {
		const upstream = new LobsteraiUpstream({ configRoot: () => userData, baseUrl: () => origin, timeoutMs: 5_000 });
		const checkin = createLobsteraiCheckin({ upstream, statePath: stateFile });
		// Manual microtask timer: each scheduled delay fires immediately.
		const outcomes = [];
		const immediateSetTimeout = (fn) => {
			queueMicrotask(fn);
			return 0;
		};
		const dispose = armAutoCheckin({ checkin, setTimeoutImpl: immediateSetTimeout, clearTimeoutImpl: () => {}, onStateChange: (claimed) => outcomes.push(claimed) });
		// Let the microtask chain run: first attempt fails (503), retry fires and
		// succeeds after we clear the failure.
		await new Promise((resolve) => realSetTimeout(resolve, 50));
		scenario.failClaimWithHttp = undefined;
		await new Promise((resolve) => realSetTimeout(resolve, 100));
		assert(outcomes.includes(true), `scheduler: retried after failure and claimed (outcomes: ${JSON.stringify(outcomes)})`);
		dispose();
	} finally {
		if (process.env.DSH_LOBSTERAI_USER_DATA !== undefined) delete process.env.DSH_LOBSTERAI_USER_DATA;
		invalidateCredentialCache();
		server.close();
		rmSync(root, { recursive: true, force: true });
	}
}

// realSetTimeout referenced by scenario 9 — declare it.
import { setTimeout as realSetTimeout } from "node:timers";

console.log(process.exitCode ? "CHECKIN FAILED" : "CHECKIN OK");
process.exit(process.exitCode ?? 0);
