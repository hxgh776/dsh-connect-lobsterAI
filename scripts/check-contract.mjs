/**
 * Wiring-contract regression gate.
 *
 * Catches the class of bug `doctor`/`probe` cannot see: they hard-code the
 * shim's `/v1` prefix themselves, so both were green while the REAL pi-ai
 * chain 404'd — `apply()` passed the shim's bare origin as `baseUrl`, and
 * pi-ai appends `/chat/completions` verbatim, landing on `/chat/completions`
 * (no `/v1`) where the shim has no route.
 *
 * Drives the real entry module against a mock Cordis context (peer packages
 * come from devDependencies, exactly like CI's `npm install`), then reads the
 * descriptors through the adapter's own profile — the same lazy `getModels()`
 * path the host consumes — and asserts every baseUrl carries the `/v1`
 * suffix. Also asserts the AUTO CHECK-IN CONTRACT: the scheduler is NOT armed
 * when the toggle is at its default (false) and IS armed when enabled, with
 * everything hermetic (no real session read, no real network, no state file
 * writes — all paths are env-pinned into a temp dir).
 */
const plugin = await import("../lib/index.js");

const assert = (cond, label) => {
	console.log(`${cond ? "✓" : "✗"} ${label}`);
	if (!cond) process.exitCode = 1;
};

assert(plugin.name === "dsh-connect-lobsterai", "entry id contract");
assert(Array.isArray(plugin.inject) && plugin.inject.includes("llm"), "inject contract");
assert(typeof plugin.Config === "function", "Config is a schemastery schema");

// The default-off contract on the schema itself.
const configDefault = (() => {
	try {
		const validate = plugin.Config?.["~standard"]?.validate;
		const probe = typeof validate === "function" ? validate({}) : undefined;
		return probe?.value;
	} catch {
		return undefined;
	}
})();
assert(configDefault?.autoCheckIn === false, `autoCheckIn schema default is false (got ${JSON.stringify(configDefault?.autoCheckIn)})`);

// Hermetic environment: settings/state/catalog files land in a temp dir, and
// no LobsterAI userData candidate exists, so the catalog serves the fallback
// rows and the session reads as signed-out.
const { mkdtempSync, writeFileSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const scratch = mkdtempSync(join(tmpdir(), "dsh-connect-lobsterai-contract-"));
process.env.DSH_LOBSTERAI_SETTINGS_FILE = join(scratch, "settings.json");
process.env.DSH_LOBSTERAI_CHECKIN_STATE_FILE = join(scratch, "checkin.json");
process.env.DSH_LOBSTERAI_CATALOG_FILE = join(scratch, "catalog.json");
process.env.DSH_LOBSTERAI_USER_DATA = join(scratch, "no-such-user-data");
// Hermetic: suppress the platform-default userData fallback so a signed-in
// install on the test machine cannot serve a REAL session/catalog here —
// the gate must exercise the embedded fallback rows, not the network.
process.env.DSH_LOBSTERAI_NO_DEFAULT_ROOT = "1";

// Instrument setTimeout BEFORE the first apply so scheduler arms are counted
// in both cases. The scheduler's initial arm is the plugin's only 15_000 ms
// timer (the shim's watchdog is 300_000 and only arms on chat requests).
const { setTimeout: realSetTimeout, clearTimeout: realClearTimeout } = await import("node:timers");
let schedulerArmCount = 0;
const armedHandles = [];
const originalSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = /** @type {any} */ ((fn, delay, ...rest) => {
	if (delay === 15_000) {
		schedulerArmCount += 1;
		const handle = originalSetTimeout(() => {}, 10 * 60_000); // never fires in-test
		armedHandles.push(handle);
		return handle;
	}
	return originalSetTimeout(fn, delay, ...rest);
});
process.on("exit", () => {
	for (const handle of armedHandles) realClearTimeout(handle);
});

const calls = { adapter: null };
const ctx = {
	fiber: { entry: { options: { id: "dsh-connect-lobsterai" } } },
	llm: {
		registerAdapter(providers, adapter) {
			calls.adapter = adapter;
			calls.providers = providers;
			return { replace() {}, dispose() {} };
		},
		registerConfigurableProviders(list) {
			calls.configurable = list;
			return () => {};
		},
		registerModelDiscovery() {
			return () => {};
		},
	},
	effect() {
		return () => {};
	},
	inject(services, fn) {
		if (services.includes("settings")) {
			fn({ settings: { configure() {
				return () => {};
			} }, effect() {} });
		}
		if (services.includes("webServer")) {
			fn({ webServer: { register() {
				return () => {};
			} } });
		}
	},
	on() {},
	emit() {},
	get() {
		return undefined;
	},
	logger: { error() {} },
};

// --- CASE 1: default (autoCheckIn off) — scheduler must NOT arm. ---
plugin.apply(ctx, {});
await new Promise((resolve) => realSetTimeout(resolve, 800));

assert(calls.adapter !== null, "registerAdapter received the PiAiAdapter instance");
assert(Array.isArray(calls.configurable) && calls.configurable[0]?.provider === "lobsterai", "registerConfigurableProviders registers the lobsterai provider");
assert(calls.providers?.includes("lobsterai") === true, "adapter is registered for the lobsterai provider");
assert(schedulerArmCount === 0, `auto check-in scheduler is NOT armed at the default (off) — arms: ${schedulerArmCount}`);

// THE regression: read the descriptors the host consumes (profile.piProvider
// is the lazy getModels() path) and assert the /v1 suffix survived the wiring.
const profile = calls.adapter.config.profiles().get("lobsterai");
const models = profile.piProvider.getModels();
assert(models.length > 0, `descriptors built (${models.length} models from fallback catalog)`);
const bad = models.filter((m) => !/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(m.baseUrl));
assert(bad.length === 0, `every baseUrl ends with /v1 (${models.length - bad.length}/${models.length})`);
if (bad.length > 0) console.log("offending baseUrls:", bad.map((m) => `${m.id} -> ${m.baseUrl}`).join(", "));

// Unit-level: toPiModel never invents or strips the suffix — the caller owns it.
const { toPiModel } = await import("../lib/index.js");
const row = { modelId: "unit", modelName: "unit", apiFormat: "openai", contextWindow: 1000 };
assert(toPiModel(row, "http://127.0.0.1:1/v1").baseUrl === "http://127.0.0.1:1/v1", "toPiModel preserves /v1 suffix verbatim");
assert(toPiModel(row, "http://127.0.0.1:1").baseUrl === "http://127.0.0.1:1", "toPiModel does not invent /v1 (caller's contract)");

// --- CASE 2: autoCheckIn on (via the persisted settings file, which the
// store reads at apply time) — the scheduler MUST arm exactly one timer. ---
writeFileSync(process.env.DSH_LOBSTERAI_SETTINGS_FILE, `${JSON.stringify({ autoCheckIn: true })}\n`, "utf8");
plugin.apply(ctx, {});
await new Promise((resolve) => realSetTimeout(resolve, 800));

assert(schedulerArmCount > 0, `auto check-in scheduler IS armed when the toggle is on (arms: ${schedulerArmCount})`);

// Restore hermetic settings so later imports are unaffected.
writeFileSync(process.env.DSH_LOBSTERAI_SETTINGS_FILE, "{}\n", "utf8");

console.log(process.exitCode ? "CONTRACT FAILED" : "CONTRACT OK");

process.exit(process.exitCode ?? 0);
