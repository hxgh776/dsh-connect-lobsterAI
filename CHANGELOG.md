# Changelog

## 0.1.1 — 2026-12-26

- 适配 DSH 0.3.0-rc.5：放开 `peerDependencies` 中 `@deepseek-ai/dsh-host-webserver`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm-pi-ai` 的版本上限到 `>=0.3.0-rc.1 <0.4.0-0`。
- 客户端移除对 `@deepseek-ai/dsh-client-ui-settings-plugins` 的注入声明（该包在 0.3 已移除）。

## 0.1.0 — 2026-11-16

- 接入本机已登录的 LobsterAI（网易有道）账号：provider `lobsterai` 注册进 DSH 模型选择器，20 行实测模型目录（OpenAI 兼容代理 `/api/proxy/v1`），`tool_calls` 由 DSH 本地执行。
- 只读积分看板：剩余/总额/今日已用与套餐（`GET /api/user/quota`）。
- 每日自动签到（默认关闭，与 trae 同族契约对齐）：仅个人账号、每台设备每天一次（换账号不重置名额）、上游 9095 与 51104 视为今日已领取、重启保留当天进度、失败退避重试、独立于模型勾选。
- 活动位 `clientVersion` 门禁适配：slot 端点按日历版本过滤（实测 semver 拿不到活动位），插件发送检测到的安装版本，回退当日日历版本（Asia/Shanghai）。
- CLI：`doctor`（五项只读自检）/ `probe`（一次真实流式调用）。
- 验证脚本：`check-syntax` / `check-contract`（含签到默认关闭契约）/ `check-checkin`（mock 上游全链路，覆盖 9095 分支）。
