/**
 * DSH Connect LobsterAI — browser half.
 *
 * This file is loaded by the desktop shell as a plain script (NOT an ES
 * module) and must stay CommonJS-shaped: the factory receives the host's
 * `require` and everything else lives inside it. An `import` statement at top
 * level kills the whole web boot with "1 entry did not activate".
 *
 * Registers one settings section ("设置 → LobsterAI") whose card shows the
 * daily check-in toggle + state, the read-only credits view and the model
 * checklist. All data comes from this plugin's own web routes —
 * allow-listed views; the access token never crosses.
 */
window.__ModuleLoader__.load({
	id: "dsh-connect-lobsterai",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");

		//#region contract
		const PLUGIN_ID = "dsh-connect-lobsterai";

		const LOBSTERAI_QUOTA_PATH = "/plugins/dsh-connect-lobsterai/quota";
		const LOBSTERAI_CATALOG_PATH = "/plugins/dsh-connect-lobsterai/catalog";
		const LOBSTERAI_STATUS_PATH = "/plugins/dsh-connect-lobsterai/status";
		const LOBSTERAI_CHECKIN_PATH = "/plugins/dsh-connect-lobsterai/checkin";
		const LOBSTERAI_SAVE_PATH = "/plugins/dsh-connect-lobsterai/__save";

		/** CSRF fence the host route requires on writes. */
		const WRITE_HEADERS = { "x-dsh-lobsterai-write": "1" };
		//#endregion

		//#region helpers
		/** Fetch a JSON route; never throws, returns undefined on failure. */
		async function fetchJson(path, options) {
			try {
				const response = await fetch(path, {
					credentials: "same-origin",
					...(options ?? {}),
				});
				if (!response.ok) return undefined;
				return await response.json();
			} catch {
				return undefined;
			}
		}

		async function fetchQuota(force, signal) {
			return await fetchJson(LOBSTERAI_QUOTA_PATH, {
				method: force ? "POST" : "GET",
				signal,
				headers: { accept: "application/json", ...(force ? WRITE_HEADERS : {}) },
			});
		}

		async function fetchCatalog(refresh, signal) {
			return await fetchJson(LOBSTERAI_CATALOG_PATH, {
				method: refresh ? "POST" : "GET",
				signal,
				headers: { accept: "application/json", ...(refresh ? WRITE_HEADERS : {}) },
			});
		}

		async function fetchStatus(signal) {
			return await fetchJson(LOBSTERAI_STATUS_PATH, { method: "GET", signal, headers: { accept: "application/json" } });
		}

		async function fetchCheckin(signal) {
			return await fetchJson(LOBSTERAI_CHECKIN_PATH, { method: "GET", signal, headers: { accept: "application/json" } });
		}

		async function runCheckinNow() {
			return await fetchJson(LOBSTERAI_CHECKIN_PATH, {
				method: "POST",
				headers: { accept: "application/json", ...WRITE_HEADERS },
			});
		}

		async function saveField(field, value) {
			return await fetchJson(LOBSTERAI_SAVE_PATH, {
				method: "POST",
				headers: { "Content-Type": "application/json", accept: "application/json", ...WRITE_HEADERS },
				body: JSON.stringify({ field, value }),
			});
		}

		function formatDateTime(ms) {
			if (!Number.isFinite(ms) || ms <= 0) return "—";
			try {
				return new Date(ms).toLocaleString();
			} catch {
				return "—";
			}
		}
		//#endregion

		//#region styles
		function ensureLobsteraiStyles() {
			if (document.getElementById("dsh-connect-lobsterai-styles")) return;
			const el = document.createElement("style");
			el.id = "dsh-connect-lobsterai-styles";
			el.textContent = `
.lbai-card { display: flex; flex-direction: column; gap: 16px; max-width: 720px; }
.lbai-header { display: flex; flex-direction: column; gap: 4px; }
.lbai-title { font-size: 15px; font-weight: 600; line-height: 1.3; }
.lbai-description { font-size: 12px; line-height: 1.5; opacity: 0.65; }
.lbai-status { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.lbai-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: currentColor; opacity: 0.35; }
.lbai-dot--ok { background: #16a34a; opacity: 1; box-shadow: 0 0 0 3px rgba(22, 163, 74, 0.15); }
.lbai-dot--warn { background: #d97706; opacity: 1; box-shadow: 0 0 0 3px rgba(217, 119, 6, 0.15); }
.lbai-status-label { font-weight: 600; }
.lbai-status-meta { opacity: 0.55; }
.lbai-section-title { font-size: 14px; font-weight: 600; opacity: 0.9; }
.lbai-points { display: flex; gap: 16px; flex-wrap: wrap; }
.lbai-point { flex: 1 1 160px; border: 1px solid var(--dsh-border, rgba(128,128,128,0.25)); border-radius: 10px; padding: 12px 14px; }
.lbai-point-value { font-size: 22px; font-weight: 600; }
.lbai-point-label { font-size: 12px; opacity: 0.65; margin-top: 2px; }
.lbai-note { font-size: 12px; opacity: 0.6; }
.lbai-hint { font-size: 12px; opacity: 0.75; }
.lbai-error { font-size: 12px; color: #d97706; }
.lbai-ok { font-size: 12px; color: #16a34a; }
.lbai-models { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px; }
.lbai-model { display: flex; align-items: center; gap: 8px; border: 1px solid var(--dsh-border, rgba(128,128,128,0.25)); border-radius: 8px; padding: 8px 10px; font-size: 13px; }
.lbai-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.lbai-button { border: 1px solid var(--dsh-border, rgba(128,128,128,0.35)); border-radius: 8px; padding: 6px 14px; font-size: 13px; cursor: pointer; background: transparent; color: inherit; }
.lbai-button--ghost { margin-left: auto; border-color: transparent; padding: 4px 10px; font-size: 12px; opacity: 0.8; }
.lbai-button--ghost:hover { border-color: var(--dsh-border, rgba(128,128,128,0.35)); opacity: 1; }
.lbai-button:disabled { opacity: 0.5; cursor: default; }
.lbai-toggle { display: flex; align-items: center; gap: 10px; font-size: 13px; }
`;
			document.head.appendChild(el);
		}
		//#endregion

		//#region card
		/**
		 * The LobsterAI settings card.
		 *
		 * Reads the check-in + quota + catalog + status routes; writes ONLY the
		 * enabled model id list and the auto check-in toggle through the save
		 * route. Everything is allow-listed on the host side — the card can
		 * render nothing secret even if it wanted.
		 */
		function LobsteraiCard(props) {
			const { t, settingsScope } = props;
			const [quota, setQuota] = react.useState(undefined);
			const [quotaBusy, setQuotaBusy] = react.useState(false);
			const [catalog, setCatalog] = react.useState(undefined);
			const [status, setStatus] = react.useState(undefined);
			const [checkin, setCheckin] = react.useState(undefined);
			const [selected, setSelected] = react.useState(null);
			const [saved, setSaved] = react.useState(false);
			const [saveError, setSaveError] = react.useState(null);
			const [claiming, setClaiming] = react.useState(false);
			const [claimNote, setClaimNote] = react.useState(null);

			const load = react.useCallback(async (refresh) => {
				setQuotaBusy(refresh === true);
				const [nextQuota, nextCatalog, nextStatus, nextCheckin] = await Promise.all([
					fetchQuota(refresh === true),
					fetchCatalog(refresh === true),
					fetchStatus(),
					fetchCheckin(),
				]);
				setQuota(nextQuota);
				setCatalog(nextCatalog);
				setStatus(nextStatus);
				setCheckin(nextCheckin);
				if (nextCatalog?.ok) {
					setSelected((previous) => {
						if (previous !== null) return previous;
						if (Array.isArray(nextCatalog.enabled)) return nextCatalog.enabled;
						return null;
					});
				}
				setQuotaBusy(false);
			}, []);

			react.useEffect(() => {
				const controller = new AbortController();
				void load(false);
				return () => controller.abort();
			}, [load]);

			// A settings snapshot bump (another writer saved) re-reads the store.
			react.useEffect(() => {
				if (settingsScope === undefined) return;
				setSelected(null);
				void load(false);
			}, [settingsScope?.revision, load]);

			const plan = quota?.plan;
			const signedIn = quota?.signedIn === true || status?.session?.signedIn === true;
			const nickname = typeof status?.session?.nickname === "string" && status.session.nickname !== "" ? status.session.nickname : null;
			const autoOn = checkin?.enabled === true;
			const dayDone = checkin?.dayDone === true;

			const toggleModel = (id) => {
				const current = selected ?? [];
				const base = Array.isArray(catalog?.enabled) ? catalog.enabled : [];
				const currentSet = new Set(selected !== null ? current : base);
				if (currentSet.has(id)) currentSet.delete(id);
				else currentSet.add(id);
				setSelected([...currentSet]);
				setSaved(false);
				setSaveError(null);
			};

			const saveSelection = async () => {
				setSaveError(null);
				const value = selected ?? [];
				const result = await saveField("enabledModelIds", value);
				if (result?.ok === true) {
					setSaved(true);
					void load(false);
				} else {
					setSaveError(result?.error ?? t("save.failed"));
				}
			};

			const toggleAutoCheckin = async () => {
				setSaveError(null);
				const result = await saveField("autoCheckIn", !autoOn);
				if (result?.ok === true) {
					void load(false);
				} else {
					setSaveError(result?.error ?? t("save.failed"));
				}
			};

			const claimNow = async () => {
				setClaiming(true);
				setClaimNote(null);
				try {
					const result = await runCheckinNow();
					setClaimNote(result ?? null);
					void load(false);
				} finally {
					setClaiming(false);
				}
			};

			const refreshCatalog = async () => {
				const next = await fetchCatalog(true);
				if (next?.ok) setCatalog(next);
				else setSaveError(t("models.catalogRefreshFailed"));
			};

			const models = Array.isArray(catalog?.models) ? catalog.models : [];
			const checkinDetail = typeof claimNote?.detail === "string" && claimNote.detail !== ""
				? claimNote.detail
				: typeof checkin?.lastError === "string" && checkin.lastError !== "" && !dayDone
					? checkin.lastError
					: null;

			return react_jsx_runtime.jsx("div", {
				className: "lbai-card",
				children: [
					react_jsx_runtime.jsxs("div", {
						className: "lbai-header",
						children: [
							react_jsx_runtime.jsx("div", { className: "lbai-title", children: t("card.title") }, "title"),
							react_jsx_runtime.jsx("div", { className: "lbai-description", children: t("card.description") }, "description"),
						],
					}, "header"),

					react_jsx_runtime.jsxs("div", {
						className: "lbai-status",
						children: [
							react_jsx_runtime.jsx("span", {
								className: signedIn ? "lbai-dot lbai-dot--ok" : "lbai-dot lbai-dot--warn",
							}, "dot"),
							react_jsx_runtime.jsx("span", {
								className: "lbai-status-label",
								children: signedIn ? t("status.signedIn") : t("status.signedOut"),
							}, "label"),
							signedIn && nickname !== null ? react_jsx_runtime.jsx("span", {
								className: "lbai-status-meta",
								children: t("status.account", { name: nickname }),
							}, "account") : null,
							react_jsx_runtime.jsx("button", {
								className: "lbai-button lbai-button--ghost",
								disabled: quotaBusy,
								onClick: () => void load(true),
								children: quotaBusy ? t("common.loading") : t("common.refresh"),
							}, "refresh"),
						],
					}, "status"),

					!signedIn ? react_jsx_runtime.jsx("div", {
						className: "lbai-hint",
						children: t("status.signedOutHint"),
					}, "signed-out") : null,

					// ---- daily check-in ----
					react_jsx_runtime.jsxs("div", {
						children: [
							react_jsx_runtime.jsx("div", { className: "lbai-section-title", children: t("checkin.title") }, "checkin-title"),
							react_jsx_runtime.jsxs("div", {
								className: "lbai-toggle",
								children: [
									react_jsx_runtime.jsx("input", {
										type: "checkbox",
										id: "lbai-auto-checkin",
										checked: autoOn,
										onChange: () => void toggleAutoCheckin(),
									}, "toggle-input"),
									react_jsx_runtime.jsx("label", { htmlFor: "lbai-auto-checkin", children: t("checkin.autoLabel") }, "toggle-label"),
								],
							}, "checkin-toggle"),
							react_jsx_runtime.jsx("div", {
								className: "lbai-note",
								children: t("checkin.autoHint"),
							}, "checkin-hint"),
							react_jsx_runtime.jsxs("div", {
								className: "lbai-actions",
								children: [
									react_jsx_runtime.jsx("button", {
										className: "lbai-button",
										disabled: claiming || !signedIn,
										onClick: () => void claimNow(),
										children: claiming ? t("checkin.claiming") : t("checkin.claimNow"),
									}, "claim-now"),
									dayDone ? react_jsx_runtime.jsx("span", { className: "lbai-ok", children: t("checkin.dayDone") }, "day-done") : null,
									typeof checkin?.creditsGranted === "number" && checkin.creditsGranted !== null ? react_jsx_runtime.jsx("span", { className: "lbai-note", children: t("checkin.granted", { credits: checkin.creditsGranted }) }, "granted") : null,
									checkinDetail !== null ? react_jsx_runtime.jsx("span", { className: "lbai-error", children: checkinDetail }, "checkin-detail") : null,
								],
							}, "checkin-actions"),
							react_jsx_runtime.jsx("div", {
								className: "lbai-note",
								children: t("checkin.attempts", { attempts: Number(checkin?.attempts ?? 0), at: formatDateTime(Number(checkin?.lastAttemptAt ?? 0)) }),
							}, "checkin-meta"),
						],
					}, "checkin-block"),

					plan !== null && plan !== undefined ? react_jsx_runtime.jsxs("div", {
						className: "lbai-points",
						children: [
							react_jsx_runtime.jsxs("div", { className: "lbai-point", children: [
								react_jsx_runtime.jsx("div", { className: "lbai-point-value", children: plan.freeCreditsRemaining ?? "—" }),
								react_jsx_runtime.jsx("div", { className: "lbai-point-label", children: t("points.remaining") }),
							] }, "remaining"),
							react_jsx_runtime.jsxs("div", { className: "lbai-point", children: [
								react_jsx_runtime.jsx("div", { className: "lbai-point-value", children: plan.freeCreditsTotal ?? "—" }),
								react_jsx_runtime.jsx("div", { className: "lbai-point-label", children: t("points.total") }),
							] }, "total"),
							react_jsx_runtime.jsxs("div", { className: "lbai-point", children: [
								react_jsx_runtime.jsx("div", { className: "lbai-point-value", children: plan.dailyCreditsUsed ?? "—" }),
								react_jsx_runtime.jsx("div", { className: "lbai-point-label", children: t("points.dailyUsed") }),
							] }, "daily-used"),
						],
					}, "points") : null,

					plan?.planName ? react_jsx_runtime.jsx("div", {
						className: "lbai-note",
						children: t("points.plan", { plan: plan.planName }),
					}, "plan") : null,

					quota?.error ? react_jsx_runtime.jsx("div", {
						className: "lbai-error",
						children: `${t("quota.errorPrefix")}${quota.error}`,
					}, "quota-error") : null,

					react_jsx_runtime.jsxs("div", {
						children: [
							react_jsx_runtime.jsxs("div", { className: "lbai-section-title", children: [
								t("models.title"),
								catalog?.source ? react_jsx_runtime.jsx("span", { className: "lbai-note", children: ` (${t("models.source")}: ${catalog.source})` }) : null,
							] }, "models-title"),
							models.length > 0 ? react_jsx_runtime.jsx("div", {
								className: "lbai-models",
								children: models.map((model) => {
									const base = Array.isArray(catalog?.enabled) ? catalog.enabled : [];
									const checked = (selected !== null ? selected : base).includes(model.id);
									return react_jsx_runtime.jsxs("label", {
										className: "lbai-model",
										children: [
											react_jsx_runtime.jsx("input", {
												type: "checkbox",
												checked,
												onChange: () => toggleModel(model.id),
											}),
											react_jsx_runtime.jsx("span", { children: model.name || model.id }),
										],
									}, `model-${model.id}`);
								}),
							}, "models") : react_jsx_runtime.jsx("div", { className: "lbai-note", children: t("models.empty") }),
							react_jsx_runtime.jsxs("div", {
								className: "lbai-actions",
								children: [
									react_jsx_runtime.jsx("button", {
										className: "lbai-button",
										disabled: selected === null,
										onClick: () => void saveSelection(),
										children: t("save.apply"),
									}, "save"),
									react_jsx_runtime.jsx("button", {
										className: "lbai-button",
										onClick: () => void refreshCatalog(),
										children: t("models.refresh"),
									}, "refresh-catalog"),
									saved ? react_jsx_runtime.jsx("span", { className: "lbai-note", children: t("save.done") }, "saved") : null,
									saveError ? react_jsx_runtime.jsx("span", { className: "lbai-error", children: saveError }, "save-error") : null,
									selected !== null ? react_jsx_runtime.jsx("span", { className: "lbai-note", children: t("save.hintWhenUnticked") }, "hint") : null,
								],
							}, "save-row"),
						],
					}, "models-block"),

					status?.session?.sessionPath ? react_jsx_runtime.jsx("div", {
						className: "lbai-note",
						children: t("status.sessionPath", { path: status.session.sessionPath }),
					}, "session-path") : null,

					react_jsx_runtime.jsx("div", {
						className: "lbai-note",
						children: t("card.privacy"),
					}, "privacy"),
				],
			}, "root");
		}
		//#endregion

		//#region locale
		const zh = {
			"card.title": "LobsterAI（有道）",
			"card.description": "复用本机已登录的 LobsterAI 账号：对话模型带思考与工具调用，积分看板只读，可开启每日自动签到。",
			"card.navLabel": "LobsterAI",
			"card.privacy": "本插件只读取 LobsterAI 桌面端自身的登录态存储（lobsterai.sqlite），不复制、不保存、不代刷新任何凭据；积分数据只读。",
			"common.refresh": "刷新",
			"common.loading": "加载中…",
			"status.signedIn": "已登录",
			"status.signedOut": "未登录",
			"status.account": "{{name}}",
			"status.signedOutHint": "未检测到本机 LobsterAI 登录态。请先打开 LobsterAI 桌面端登录，再回来刷新。",
			"status.sessionPath": "登录态文件：{{path}}",
			"checkin.title": "每日签到",
			"checkin.autoLabel": "每日自动签到",
			"checkin.autoHint": "默认关闭。仅个人账号参与；按「每台设备每天一次」计，换账号不重置当日名额；重启保留当天进度；失败自动重试；独立于模型勾选。",
			"checkin.claimNow": "立即签到",
			"checkin.claiming": "签到中…",
			"checkin.dayDone": "今日已完成",
			"checkin.granted": "已领 {{credits}} 积分",
			"checkin.attempts": "今日尝试 {{attempts}} 次 · 最近 {{at}}",
			"points.remaining": "剩余积分",
			"points.total": "积分总额",
			"points.dailyUsed": "今日已用",
			"points.plan": "套餐：{{plan}}",
			"quota.errorPrefix": "额度读取失败：",
			"models.title": "模型清单",
			"models.source": "来源",
			"models.empty": "暂无模型（服务器不可达且无缓存）",
			"models.refresh": "刷新目录",
			"models.catalogRefreshFailed": "目录刷新失败",
			"save.apply": "保存模型选择",
			"save.done": "已保存",
			"save.failed": "保存失败",
			"save.hintWhenUnticked": "未选择任何模型时展示全部",
		};

		const en = {
			"card.title": "LobsterAI (NetEase Youdao)",
			"card.description": "Reuses the locally signed-in LobsterAI account: chat models with tools executed locally by DSH, a read-only credits dashboard, and an opt-in daily auto check-in.",
			"card.navLabel": "LobsterAI",
			"card.privacy": "This plugin only reads LobsterAI desktop's own credential store (lobsterai.sqlite). Nothing is copied, stored, or refreshed on your behalf; all quota data is read-only.",
			"common.refresh": "Refresh",
			"common.loading": "Loading…",
			"status.signedIn": "Signed in",
			"status.signedOut": "Not signed in",
			"status.account": "{{name}}",
			"status.signedOutHint": "No local LobsterAI session found. Sign in from the LobsterAI desktop app, then refresh here.",
			"status.sessionPath": "Session file: {{path}}",
			"checkin.title": "Daily check-in",
			"checkin.autoLabel": "Daily auto check-in",
			"checkin.autoHint": "Off by default. Personal accounts only; counted once per device per day — switching accounts does not reset the day; progress survives restarts; failures retry automatically; independent of the model selection.",
			"checkin.claimNow": "Check in now",
			"checkin.claiming": "Claiming…",
			"checkin.dayDone": "Done for today",
			"checkin.granted": "+{{credits}} credits",
			"checkin.attempts": "{{attempts}} attempt(s) today · last {{at}}",
			"points.remaining": "Credits remaining",
			"points.total": "Credits total",
			"points.dailyUsed": "Used today",
			"points.plan": "Plan: {{plan}}",
			"quota.errorPrefix": "Quota read failed: ",
			"models.title": "Models",
			"models.source": "source",
			"models.empty": "No models (server unreachable and no cache)",
			"models.refresh": "Refresh catalog",
			"models.catalogRefreshFailed": "Catalog refresh failed",
			"save.apply": "Save model selection",
			"save.done": "Saved",
			"save.failed": "Save failed",
			"save.hintWhenUnticked": "Nothing ticked serves the full catalog",
		};

		const translator = (key, params) => {
			const table = (typeof navigator !== "undefined" && String(navigator.language || "").toLowerCase().startsWith("zh") ? zh : en);
			let text = table[key] ?? zh[key] ?? key;
			if (params !== undefined && typeof text === "string") {
				for (const [name, value] of Object.entries(params)) {
					text = text.replaceAll(`{{${name}}}`, String(value));
				}
			}
			return text;
		};
		//#endregion

		//#region registration
		const name = "dsh-connect-lobsterai-client";
		const inject = ["slots", "locale"];

		function apply(ctx) {
			try {
				ctx.effect(() => ctx.locale.register(PLUGIN_ID, { zh, en }), "dsh-connect-lobsterai: card copy");
				const t = ctx.locale.bind(PLUGIN_ID);

				// Soft service probe: reading an undeclared property THROWS, so the
				// settings seat must be reached through ctx.get().
				const softGet = (serviceName) => ctx.get(serviceName);
				let settingsScope;
				const forms = softGet("configForms");
				if (forms !== undefined) {
					let ns = PLUGIN_ID;
					try {
						const served = (forms.describe().getSnapshot().view?.namespaces ?? [])
							.find((entry) => entry.ns === ns || /lobsterai/i.test(entry.ns));
						if (served !== undefined) ns = served.ns;
					} catch {}
					settingsScope = forms.get(ns);
				}

				const registerCard = (slotName, key) => {
					try {
						ctx.slots.inject(slotName, () => ctx.slots.register({
							name: slotName,
							key,
							priority: 30,
							inject: () => (settingsScope === undefined ? { t } : { t, settingsScope }),
						}, LobsteraiCard));
					} catch (error) {
						console.error(`[dsh-connect-lobsterai] card slot "${slotName}" failed to register (host provider unaffected):`, error);
					}
				};
				registerCard("plugins.bundle.config", PLUGIN_ID);
				registerCard("plugins.row.config", `${PLUGIN_ID}#${PLUGIN_ID}`);

				// Top-level entry in the SETTINGS LEFT-HAND NAV ("设置 → LobsterAI").
				// Descriptor fields here are id/order/label (NOT key/priority), per
				// the two plugins the sibling documents as provably appearing.
				try {
					ctx.slots.inject("settings.section", () => ctx.slots.register({
						name: "settings.section",
						id: PLUGIN_ID,
						order: 41,
						label: () => t("card.navLabel"),
						inject: () => (settingsScope === undefined ? { t } : { t, settingsScope }),
					}, LobsteraiCard));
				} catch (error) {
					console.error("[dsh-connect-lobsterai] settings.section failed to register (host provider unaffected):", error);
				}

				try {
					ensureLobsteraiStyles();
				} catch {}
			} catch (error) {
				console.error("[dsh-connect-lobsterai] client card failed to load (host provider unaffected):", error);
			}
		}
		//#endregion

		exports.LobsteraiCard = LobsteraiCard;
		exports.apply = apply;
		exports.en = en;
		exports.inject = inject;
		exports.name = name;
		exports.translator = translator;
		exports.zh = zh;
		return module.exports;
	},
});
