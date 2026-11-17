#!/usr/bin/env node
/**
 * `dsh-connect-lobsterai` — the plugin's CLI alias.
 *
 * Subcommands dispatch to the two diagnostic bins:
 *   doctor [flags]   every check, no quota consumed, no claim
 *   probe [flags]    one real streaming call (costs a fraction of a credit)
 *
 * @module dsh-connect-lobsterai/bin
 */

import { main as doctorMain } from "./cli-doctor.js";
import { main as probeMain } from "./cli-probe.js";

const argv = process.argv.slice(2);
const subcommand = String(argv[0] ?? "").toLowerCase();

if (subcommand === "doctor") {
	await doctorMain(argv.slice(1));
} else if (subcommand === "probe") {
	await probeMain(argv.slice(1));
} else {
	console.log("用法：dsh-connect-lobsterai <doctor|probe> [flags]");
	console.log("  doctor  逐项自检（不消耗积分、不触发签到）；flags：--json --user-data <dir> --base-url <url>");
	console.log("  probe   发起一次真实流式对话（消耗少量积分）；flags：--prompt/-p --model/-m --tools --json --timeout-ms <ms> --user-data <dir> --base-url <url>");
	process.exitCode = subcommand === "" ? 0 : 2;
}
