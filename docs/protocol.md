# LobsterAI 上游协议实测记录

本插件的每一条上游约定都来自对 **LobsterAI 桌面端 2026.11.16**（Windows x64，已登录状态，2026-11-16 实测）的逆向与只读探针，不是猜测。记录如下，供后续维护者核对。本文件只描述协议；任何账号个人数据（用户名、token、余额）都不入档。

## 1. 登录态与本机存储

- LobsterAI 是 Electron 应用，状态存放在 Electron `userData` 目录（Windows `%APPDATA%\LobsterAI`，macOS `~/Library/Application Support/LobsterAI`，Linux `$XDG_CONFIG_HOME/LobsterAI`）。
- 其主进程使用 `SqliteStore`（`SqliteStore.create(app.getPath("userData"))`），落盘为 `lobsterai.sqlite`，核心表 `kv (key TEXT, value TEXT, updated_at INTEGER)`。
- 登录会话在该表的两行：
  - `auth_tokens` → `{"accessToken":"<JWT>","refreshToken":"<token>"}`
  - `auth_user` → `{"yid":"urs-…@163.com","avatarUrl":null,"nickname":"…","id":"<数字用户id>","status":1}`
- accessToken 为 HS512 JWT，`sub` 即数字用户 id。token 由 LobsterAI 自己的 `AuthSessionManager` 负责刷新（`saveAuthTokens` 写回同一 kv 行）；**本插件只读，不刷新、不写回**——token 过期时上游回 HTTP 401，插件报 `session_dead`，打开 LobsterAI 桌面端即可刷新。
- 实测：以 `node:sqlite` 的 `readOnly` 连接打开正在运行的 LobsterAI 的 store，可以读到 `auth_tokens`（WAL 模式读者不阻塞写者）。

## 2. 服务器地址

- 主进程 `getServerApiBaseUrl()`：生产 `https://lobsterai-server.youdao.com`，测试环境 `https://lobsterai-server.inner.youdao.com`（`app_config.app.testMode` 或未打包时切换）。插件可经设置 `baseUrl` 覆盖。
- 另有 `https://openapi.youdao.com/llmgateway/api/v1/chat/completions`（有道智云按 key 计费网关，非登录态路径）与 `https://api-overmind.youdao.com`（商店/更新）——本插件不使用。

## 3. 鉴权

- 所有 `/api/*` 登录态接口只带一个头：`Authorization: Bearer <accessToken>`（与客户端 `AuthSessionManager.fetchWithAuth` 一致）。
- 活动（签到）类请求额外携带 `Cache-Control: no-store`（客户端 `request$4` 固定设置）。
- `appendKeyfromQuery`/`withKeyfromBody`（firstKeyfrom/latestKeyfrom/uuid/userId/version）是客户端归因字段；实测**不带它们**的请求（quota / slot / context / models）均正常返回，插件不发送。

## 4. 接口

### GET /api/user/quota

`Authorization` 头，HTTP 200，envelope `{"code":0,"message":"success","data":{…}}`。实测 data 字段：

`subscriptionProvider, deploymentEntitled, shareEntitled, appleSubscriptionManagementUrl, freeCreditsTotal, planName, canCancelLegacySubscription, dailyCreditsUsed, freeCreditsRemaining, freeCreditsUsed, freeCreditsExpiresAt, hasPaidCredits, hasAppleSubscription, subscriptionStatus, freeCreditsExpired`

实测值样例（个人免费账号）：`planName: "免费"`, `subscriptionStatus: "free"`, `dailyCreditsUsed: 0`。`subscriptionStatus: "enterprise"` 即企业账号（签到跳过的判定依据）。

### GET /api/models/available

`Authorization` 头。envelope data 为数组（实测 20 行），每行：

- `modelId` / `modelName`（如 `deepseek-flash` / `DeepSeek-V4.1-Flash`）
- `provider: "LobsterAI"`、`apiFormat: "openai"`（本插件只服务该格式）
- `contextWindow`（400000–1048576）、`costMultiplier`（分时计价倍率，如空闲 x0.05 / 高峰更高）
- `supportsImage` / `supportsThinking` / `thinkingConfig: {options:[{level,openclawLevel}], defaultLevel}`（档位 off/high/max）
- `supportsToolCalling` / `agenticReady`（实测为 null）、`explicitContextCache`
- `accessible`（false = 该账号不可用，实测 2 行）/ `busy` / `restrictionHint`
- `limitedFree*`（限时免费标记）、`subscriptionPriority`、`presetId`（实测 null）
- **无 `maxTokens` 字段** —— 插件按同类约定回落 32000。

### POST /api/proxy/v1/chat/completions

`Authorization` 头，OpenAI 兼容。这是登录态账号跑套餐模型的原生通道：客户端 `tryLobsteraiServerFallback` 以 `baseURL = ${server}/api/proxy/v1`、`apiKey = accessToken`、`apiFormat = "openai"` 装配 provider。SSE 流式、`tools`、usage chunk、`data: [DONE]` 均按 OpenAI 形状透传（shim 原样转发，DSH 本地执行 `tool_calls` 后回传结果）。

> 思考档位：桌面端通过自有 `thinkingConfig`/`X-LobsterAI-Client-Capabilities`（`lobsterai-options-v1`）通道控制思考档；**OpenAI 代理是否接受裸 `reasoning_effort` 字段未实测验证**，因此本插件不向 DSH 声明 thinking 档位选择（`supportsReasoningEffort: false`），由服务端按各模型 `defaultLevel` 兜底。这是本插件记录的唯一协议缺口。

### GET /api/client-activities/slot（每日签到活动位）

Query：`placement=desktop_sidebar&clientVersion=<v>&containerApiVersion=2&platform=win32`（`containerApiVersion` 的 2 = 桌面端常量 `ActivityContainerApiVersion.NativeDailyCheckInV1`）。

**`clientVersion` 门禁（实测 2026-11-16）**：该端点按客户端版本过滤活动位——日历版本返回真实活动，语义版本返回空位：

| clientVersion | platform | 返回 |
|---|---|---|
| `2026.11.16` | win32 | `slotState: "available"` + daily_check_in 活动 ✓ |
| `2026.11.16` | darwin | 同上 ✓（跨平台无碍） |
| `0.0.0` / `0.1.0` | win32 | `code:0, slotState:"empty"`，无 activity ✗ |

因此插件**绝不**把自己的 semver 当 `clientVersion` 发送：优先读 Windows 安装日志（userData 根下 `install-timing.log` 的最后一个 `installer_version=<日历版本>`），读不到时回退当日日历版本（`YYYY.M.D`，Asia/Shanghai——应用自身的版本方案，实测通过门禁）。

实测返回（clientVersion=2026.11.16）：

```json
{"code":0,"data":{"slotState":"available","activity":{
  "activityCode":"daily-check-in-evergreen-prod-20260814",
  "configRevision":1,
  "activityType":"daily_check_in",
  "placement":"desktop_sidebar",
  "templateKey":"native_daily_check_in_v1",
  "loginRequired":true,"timezone":"Asia/Shanghai",
  "startAt":"2026-08-13T16:00:00Z","endAt":"2126-07-20T16:00:00Z",
  "periodLabel":"…","cardTitle":"…","guestModal*":"…","modal*":"…","posterUrl":"…","autoPopup*":"…"
}}}
```

### GET /api/client-activities/{activityCode}/context?configRevision=1

实测返回（已签状态）：

```json
{"code":0,"data":{
  "activityCode":"…","configRevision":1,
  "lifecycleState":"active","authenticated":true,"loginRequired":true,
  "serverTime":"2026-11-16T15:01:…Z",
  "state":{"totalDays":36500,"claimedDays":1,"remainingDays":36499,
           "claimedToday":true,"completed":false,
           "rewardCredits":100,"claimedCredits":100,"timezone":"Asia/Shanghai"},
  "actions":[]   <!-- 已签后为空；可签时为 ["check_in"] -->
}}
```

可领取的判定（与客户端 `canClaimDailyCheckIn` 一致）：`authenticated === true && !state.claimedToday && !state.completed && actions.includes("check_in")`。

### POST /api/client-activities/{activityCode}/actions/check_in

Body：`{"configRevision":1,"idempotencyKey":"daily-check-in-<uuid>","payload":{}}`（idempotencyKey ≤ 64 字符，客户端 `createIdempotencyKey` 同款形状）。成功 envelope：

```json
{"code":0,"data":{"result":{"creditsGranted":100,"…":"…"},"context":{…签到后 context…}}}
```

这是插件唯一可能产生消耗的调用，且仅在用户开启自动签到或按下卡片按钮时发出。

### 活动/业务错误码

envelope `{"code":<非0>,"message":"…"}`（客户端 `ActivityServerErrorCode`）：

| code | 含义 | 插件处理 |
|---|---|---|
| 51101 | NotActive（活动不在期） | 当日无需签到（not_active，关闭当日） |
| 51102 | LoginRequired | login_required，可重试 |
| 51103 | ActionInvalid | failed，可重试 |
| **51104** | **AlreadyClaimed（今日已领取）** | **视为签到完成，关闭当日** |
| 51105 | ConfigInvalid | failed，可重试 |
| 51106 | RevisionMismatch（配置版本变化） | 重拉 slot/context 一次后重试 |
| **9095** | **trae 同族的「本机今日已领取」码** | **与 51104 同样视为已领取，关闭当日**（issue 契约要求） |

会话失效：HTTP 401/403 → `session_dead`；限流 HTTP 429；5xx → upstream，可重试。

## 5. 桌面端签到语义（本插件对齐的参考行为）

- 每日积分礼为常驻活动（evergreen：startAt 2026-08，endAt 2126-07），`rewardCredits` 100/日，按 `Asia/Shanghai` 时区的「 claimedToday 」计。
- 客户端通过埋点 `lobsterai_daily_check_in_action` / `lobsterai_activity_claim_*` 跟踪签到漏斗。
- 与 trae 同族的对齐语义（issue 契约）：默认关闭、仅个人账号、按「每台设备每天一次」计（换账号不重置名额）、上游返回 9095 视为今日已领取、重启保留当天进度、失败自动重试、独立于自动挑号开关。LobsterAI 服务端自身的 `claimedToday` 是按账号计的；插件的「每设备一次」由本地状态文件（`~/.dsh/dsh-connect-lobsterai.checkin.json`，键 = 设备键 + 日期）强制执行——先签到的账号关闭当日名额，换号不重开。

## 6. 本插件不使用的部分

- 账号登录/换 token 接口族（`/api/auth/exchange`、`/api/auth/logout`）——登录始终在 LobsterAI 桌面端完成，插件绝不代登录、绝不代刷新。
- 媒体生成（`/api/media/*`）、分享（`/api/html-shares/*`）、企业上下文（`/api/enterprise/context`）、`/api/subscription-trial`、campaign 终局奖励（`/api/credits-reset-campaign/free-credits/claim`，那是另一个活动形态）。
- `openapi.youdao.com/llmgateway`（按 key 计费网关）与浏览器凭据服务（safeStorage 加密，与登录态无关）。
