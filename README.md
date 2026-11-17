# DSH Connect LobsterAI

把本机已登录的 [LobsterAI](https://lobsterai.youdao.com)（网易有道）账号接入 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)：LobsterAI 的套餐模型出现在 DSH 模型选择器，结构化工具调用（`tool_calls`）由 DSH 本地执行，附带只读积分/每日额度看板，并支持**每日自动签到**（默认关闭）。

架构与工程约定参照 `dsh-connect-trae` 与 `dsh-connect-loomy`（同族 DSH bundle 插件）。

**平台支持：Windows / macOS / Linux。** 插件读取 LobsterAI 桌面端的 Electron userData 目录（各平台默认位置见下），需要 Node.js ≥ 22.19（使用内置 `node:sqlite`）。

## 前提：先在 LobsterAI 桌面端登录

插件**不做登录**，也绝不代登录、不代刷新 token。它只以只读方式打开 LobsterAI 自己的凭据存储（`lobsterai.sqlite` 的 `kv.auth_tokens` 行）。请先安装并登录 LobsterAI 桌面客户端，再使用本插件；accessToken 过期时（上游回 401）打开 LobsterAI 一次即可刷新，插件自动跟随新的会话。

- Windows：`%APPDATA%\LobsterAI\lobsterai.sqlite`
- macOS：`~/Library/Application Support/LobsterAI/lobsterai.sqlite`
- Linux：`~/.config/LobsterAI/lobsterai.sqlite`

## 工作方式

```
DSH (pi-ai provider, openai-completions)
  → 进程内 loopback shim（127.0.0.1 随机端口 + 进程内随机 secret）
    → LobsterAI 服务器 OpenAI 兼容代理
      https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions
      （Authorization: Bearer <accessToken>）
```

- **登录态**：只读 LobsterAI 自己的 sqlite 存储。不复制、不密封、不写回、不代刷新；凭据始终留在 LobsterAI 自己的文件里，本插件不保存任何副本。
- **上游**：桌面端登录态模型的原生通道就是 `${server}/api/proxy/v1`（`apiFormat: "openai"`），SSE 流式、`tools`、usage chunk、`[DONE]` 按 OpenAI 形状透传，无需协议转换；DSH 本地执行 `bash` / `read` / `write` / `edit` 等工具后把结果回传模型。
- **模型目录**：启动时从 `GET /api/models/available` 发现并缓存到 `~/.dsh/dsh-connect-lobsterai.catalog.json`；服务器不可达时回落缓存，再回落内置清单（2026-11-16 实测 20 行）；用户勾选（`enabledModelIds`）永不被清空。`apiFormat ≠ openai` 与 `accessible: false` 的行不进入选择器。
- **隔离**：只读写 `dsh-connect-lobsterai` 自己的设置命名空间与 `~/.dsh/dsh-connect-lobsterai.*.json`，不与其它插件共享账号、凭据、目录、开关。

## 模型清单

来自 LobsterAI 服务器实测目录（2026-11-16，个人免费账号），以服务器实时发现为准。倍率为**空闲时段**计费倍率（高峰 09:00–12:00、14:00–18:00 北京时间上浮），随目录刷新更新并内嵌在模型名里：

| 模型 | 空闲倍率 | 视觉 | 上下文 |
|---|---|---|---|
| `deepseek-flash` | x0.05 | ✓ | 400k |
| `qwen3.8-flash` | x0.06 | ✓ | 1M |
| `glm-5.3-flash` | x0.06 | ✓ | 1M |
| `glm-5.3-flashx` | x0.15 | ✓ | 1M |
| `MiniMax-M3.1-Flash` | x0.10 | ✓ | 1M |
| `deepseek-v4-flash` | x0.12 | — | 400k |
| `deepseek-v4-pro` | x0.26 | — | 1M |
| …共 20 行（含 qwen3.8-max、glm-5.3、kimi-k3.1-pro、MiniMax-M3、doubao-seed-2-1-pro 等） | | | |

思考档位说明：LobsterAI 通过自有 `thinkingConfig`（off/high/max）通道控制思考档；OpenAI 代理是否接受裸 `reasoning_effort` 字段**未验证**，因此本插件不向 DSH 暴露思考档选择器，由服务端按各模型默认档兜底（详见 [docs/protocol.md](docs/protocol.md) 的缺口记录）。

## 安装

### 方式一：预构建包（推荐）

从 Releases 下载 `dsh-connect-lobsterai.tgz`，然后：

```
dsh plugin --profile desktop add <下载路径>\dsh-connect-lobsterai.tgz
```

### 方式二：从源码

```
git clone https://github.com/hxgh776/dsh-connect-lobsterAI
dsh plugin --profile desktop add <仓库路径>
```

`@deepseek-ai/*` 与 `@earendil-works/pi-ai` 为 peerDependencies，由 DSH 宿主提供，不打包。安装、更新或卸载 bundle 后，需要重启对应的 DSH 进程。

## 每日自动签到（默认关闭）

设置 → LobsterAI → 「每日自动签到」。行为与 `dsh-connect-trae` 的签到契约完全对齐：

- **默认关闭**——只有勾选后插件才会签到；该开关独立于模型勾选（`enabledModelIds`），互不影响。
- **仅个人账号**——当前登录账号为企业订阅（`subscriptionStatus: "enterprise"`）时不参与签到；换到个人账号后会重新评估。
- **每台设备每天一次**——「已领取」标记按**设备**（主机名+平台+系统用户的稳定哈希）记录，不按账号记录：当天先签到的账号关闭当日名额，**换账号不会重置名额**、也不会再次领取。
- **上游返回 `9095` 视为今日已领取**——trae 同族的「本机今日已领取」码；LobsterAI 自己的 `51104 AlreadyClaimed` 同样视为完成。
- **重启保留当天进度**——进度持久化在 `~/.dsh/dsh-connect-lobsterai.checkin.json`（键 = 设备键 + 本地日期），DSH 重启后不会重复领取。
- **失败自动重试**——网络/5xx/登录态临时失效按 5min → 15min → 30min → 1h×3 的退避重试；服务端 `claimedToday` 已为真时不发任何领取请求。
- 领取动作是本插件**唯一**会产生消耗的调用（每日积分礼 +100），仅在勾选或按下「立即签到」时发出；`doctor` 只读检查（slot + context）永不触发领取。

## 积分看板（只读）

设置 → LobsterAI：

- 剩余积分 / 积分总额 / 今日已用（来自 `GET /api/user/quota` 的 `freeCreditsRemaining` / `freeCreditsTotal` / `dailyCreditsUsed`）
- 当前套餐（`planName`）
- 模型清单勾选（写入 `enabledModelIds`；不勾选即展示全部）

除领取签到外全部只读。

## CLI 诊断

```
node lib/cli-doctor.js [--json] [--user-data <dir>] [--base-url <url>]
node lib/cli-probe.js [--prompt/-p ...] [--model/-m deepseek-flash] [--tools] [--json] [--timeout-ms ...]
node lib/bin.js doctor | probe
```

- `doctor` 五项检查（登录态行 → 额度 → shim 装配与鉴权守卫 → 模型目录 → 签到状态），**不消耗积分、不触发领取**；退出码 0/1/2。
- `probe` 走完整 shim 链路发起**一次**真实流式对话，默认模型为空闲倍率最低的 `deepseek-flash`（x0.05）；`--tools` 同时验证工具调用通路。**会消耗少量积分**。退出码 2/3/4/5/1/0。

## 隐私

- **只读 LobsterAI 的 sqlite 登录态存储，不复制、不密封、不写回。** accessToken 只出现在本插件进程到 LobsterAI 服务器的 HTTPS 请求头里，不落盘、不进日志、不出现在任何 web 路由响应中。插件也不代刷新 token（刷新属于 LobsterAI 自己的会话管理器）。
- web 路由（`/plugins/dsh-connect-lobsterai/{quota,catalog,status,checkin,__save}`）仅回允许清单视图；入口先过宿主 Connection 的 `requestRejection`（Host/Origin 门禁 + DSH 界面同源请求携带的浏览器凭据，外部进程调用与跨站页面发起的请求都会被 401/403 拒绝），再叠加 loopback Host/Origin + `sec-fetch-site` 门禁兜底；写路由额外要求 `x-dsh-lobsterai-write` 头（CSRF 防护）。
- loopback shim：随机端口 + 进程内随机 secret（`timingSafeEqual` 校验）+ 64MB 请求体上限 + 300s 流式空闲看门狗。
- 仓库内不含任何凭据与个人数据；协议文档已脱敏（见 [docs/protocol.md](docs/protocol.md)）。

## 协议依据

上游接口、鉴权头、活动（签到）端点与错误码的实测证据见 [docs/protocol.md](docs/protocol.md)。每一条接口约定都来自对本机 LobsterAI 桌面端 2026.11.16 的逆向与只读探针，非猜测。

## 开发

```
npm install
npm run typecheck          # tsc --allowJs --checkJs（JSDoc 检查）
node scripts/check-syntax.mjs    # node --check 全部 lib/*.js + client.js CJS 形状守卫
node scripts/check-contract.mjs  # 接线契约（/v1 后缀 + 签到默认关闭契约）
node scripts/check-checkin.mjs   # 签到全链路（mock 服务器，含 9095/51104/重试/设备日分支）
npm run doctor / npm run probe
```

CI 在 ubuntu + windows 上跑同一组检查。

## License

MIT
