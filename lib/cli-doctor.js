/**
 * `doctor` — every check runs WITHOUT touching inference quota or claiming
 * any daily gift.
 *
 * Checks: LobsterAI session row → quota probe → shim assembly (healthz +
 * bearer guard) → model catalog → check-in state (slot + context reads only).
 * `--json` for machines; exit codes 0 all-ok / 1 some-failed / 2 crash.
 * Never prints the access token.
 *
 * @module dsh-connect-lobsterai/cli-doctor
 */

import { createLobsteraiShim } from "./lobsterai-shim.js";
import { chatModelsOf, FALLBACK_LOBSTERAI_MODELS } from "./lobsterai-catalog.js";
import { LobsteraiError, readLobsteraiSession } from "./lobsterai-credentials.js";
import { createLobsteraiDiscovery } from "./lobsterai-discovery.js";
import { configRootCandidates } from "./lobsterai-paths.js";
import { LobsteraiUpstream } from "./lobsterai-upstream.js";
import { readCheckinState, localDateKey, deviceKeyOf, isDayDone } from "./lobsterai-checkin.js";
import { checkinStateFilePath } from "./lobsterai-paths.js";

/** @typedef {{name: string, status: "ok"|"fail"|"skip", detail: string, data?: object}} Check */

function safeMessage(error) {
	return String(error?.message ?? "unknown error").slice(0, 200);
}

/**
 * Run every doctor check.
 *
 * @param {{ configRoot?: string, baseUrl?: string }} [options]
 * @returns {Promise<{ ok: boolean, checks: Check[] }>}
 */
export async function runDoctor(options = {}) {
	/** @type {Check[]} */
	const checks = [];
	const upstream = new LobsteraiUpstream({
		configRoot: () => options.configRoot ?? "",
		baseUrl: () => options.baseUrl ?? "",
		timeoutMs: 20_000,
	});

	// 1. Session row — the local login state this plugin reuses.
	const session = readLobsteraiSession(options.configRoot ?? "");
	if (session) {
		checks.push({
			name: "credentials",
			status: "ok",
			detail: `已读取 LobsterAI 登录态（${session.path}）`,
			data: { userId: session.userId ? `${session.userId.slice(0, 4)}…` : null, sessionPath: session.path },
		});
	} else {
		const candidates = configRootCandidates(options.configRoot ?? "");
		checks.push({
			name: "credentials",
			status: candidates.length > 0 ? "fail" : "skip",
			detail: candidates.length > 0
				? `未在 LobsterAI 的 lobsterai.sqlite 中找到 auth_tokens（检查过：${candidates.join("；")}）。请先在 LobsterAI 桌面端登录。`
				: "本机未找到 LobsterAI userData 目录（且未配置 configRoot 覆盖）。",
			data: { candidates },
		});
	}

	// 2. Quota — cheapest authenticated call, proves the token works.
	if (session) {
		try {
			const quota = await upstream.fetchQuota();
			checks.push({
				name: "account",
				status: "ok",
				detail: `额度读取成功（套餐 ${quota?.planName ?? "?"}，剩余 ${quota?.freeCreditsRemaining ?? "?"}）`,
				data: { planName: quota?.planName ?? null, subscriptionStatus: quota?.subscriptionStatus ?? null },
			});
		} catch (error) {
			const kind = error instanceof LobsteraiError ? error.kind : "upstream";
			checks.push({ name: "account", status: "fail", detail: safeMessage(error), data: { kind } });
		}
	} else {
		checks.push({ name: "account", status: "skip", detail: "未登录，跳过" });
	}

	// 3. Shim assembly — bind, healthz, and the bearer guard must reject.
	try {
		const shim = createLobsteraiShim({
			upstream,
			modelsProvider: () => chatModelsOf(FALLBACK_LOBSTERAI_MODELS),
		});
		await shim.ready;
		const origin = shim.baseUrl();
		const healthz = await fetch(`${origin}/healthz`, {
			headers: { Authorization: `Bearer ${shim.token()}` },
			signal: AbortSignal.timeout(5_000),
		});
		const healthzBody = await healthz.json().catch(() => ({}));
		let guardOk = false;
		try {
			const unauthed = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(5_000) });
			guardOk = unauthed.status === 401;
		} catch {
			guardOk = false;
		}
		const ok = healthz.status === 200 && healthzBody?.ok === true && guardOk;
		checks.push({
			name: "provider",
			status: ok ? "ok" : "fail",
			detail: ok
				? `loopback shim 已就绪（${origin}），鉴权守卫生效`
				: `shim 自检失败（healthz=${healthz.status}, bearer-guard=${guardOk ? "ok" : "fail"}）`,
			data: { origin, healthz: healthz.status, bearerGuard: guardOk },
		});
		shim.close();
	} catch (error) {
		checks.push({ name: "provider", status: "fail", detail: safeMessage(error) });
	}

	// 4. Catalog — the server rows that will feed the DSH picker.
	try {
		const discovery = createLobsteraiDiscovery(upstream);
		const source = await discovery.refresh();
		const rows = discovery.current();
		const ok = rows.length > 0;
		checks.push({
			name: "models",
			status: ok ? "ok" : "fail",
			detail: ok
				? `模型目录就绪（来源 ${source}，${rows.length} 个对话模型）：${rows.map((row) => row.modelId).join(", ")}`
				: "模型目录为空",
			data: { source, count: rows.length, ids: rows.map((row) => row.modelId) },
		});
	} catch (error) {
		checks.push({ name: "models", status: "fail", detail: safeMessage(error) });
	}

	// 5. Check-in state — read-only (slot + context), never claims.
	if (session) {
		try {
			const slot = await upstream.activitySlot();
			const activity = slot?.activity;
			const isDaily = activity?.activityType === "daily_check_in";
			if (!isDaily) {
				checks.push({ name: "checkin", status: "skip", detail: "当前没有每日签到活动（slot 未返回 daily_check_in）" });
			} else {
				const context = await upstream.activityContext(String(activity.activityCode), Number(activity.configRevision));
				const state = context?.state ?? {};
				const persisted = readCheckinState(checkinStateFilePath());
				const dayDone = isDayDone(persisted, localDateKey(), deviceKeyOf());
				checks.push({
					name: "checkin",
					status: "ok",
					detail: `每日签到活动 ${activity.activityCode}（rev ${activity.configRevision}）；服务端 claimedToday=${state.claimedToday === true}，本插件今日标记=${dayDone ? persisted.status : "无"}`,
					data: {
						activityCode: activity.activityCode,
						configRevision: activity.configRevision,
						claimedToday: state.claimedToday === true,
						rewardCredits: state.rewardCredits ?? null,
						actions: Array.isArray(context?.actions) ? context.actions : [],
						localState: dayDone ? persisted.status : null,
					},
				});
			}
		} catch (error) {
			checks.push({ name: "checkin", status: "fail", detail: safeMessage(error) });
		}
	} else {
		checks.push({ name: "checkin", status: "skip", detail: "未登录，跳过" });
	}

	return { ok: checks.every((check) => check.status !== "fail"), checks };
}

/** CLI entry. */
export async function main(argv = process.argv.slice(2)) {
	const jsonOut = argv.includes("--json");
	const configRootFlag = argv.includes("--config-root") || argv.includes("--user-data") ? argv[argv.indexOf("--user-data") !== -1 ? argv.indexOf("--user-data") : argv.indexOf("--config-root") + 1] : undefined;
	const baseUrlFlag = argv.includes("--base-url") ? argv[argv.indexOf("--base-url") + 1] : undefined;

	try {
		const result = await runDoctor({
			configRoot: configRootFlag === undefined ? undefined : String(configRootFlag),
			baseUrl: baseUrlFlag === undefined ? undefined : String(baseUrlFlag),
		});
		if (jsonOut) {
			process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
		} else {
			console.log("dsh-connect-lobsterai doctor");
			for (const check of result.checks) {
				const mark = check.status === "ok" ? "✓" : check.status === "fail" ? "✗" : "–";
				console.log(` ${mark} ${check.name}: ${check.status} — ${check.detail}`);
			}
			console.log(result.ok ? "\n全部检查通过。" : "\n存在未通过的检查。");
		}
		process.exitCode = result.ok ? 0 : 1;
	} catch (error) {
		if (jsonOut) process.stdout.write(`${JSON.stringify({ ok: false, crash: safeMessage(error) }, null, 2)}\n`);
		else console.error("doctor crashed:", safeMessage(error));
		process.exitCode = 2;
	}
}

// Self-detect direct execution (bin alias imports main() itself).
if (/cli-doctor\.(js|ts|mjs)$/.test(String(process.argv[1] ?? ""))) {
	await main();
}
