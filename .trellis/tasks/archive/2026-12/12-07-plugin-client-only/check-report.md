---
mode: inline-self-check
agent: main-session
session: pi-20261207-plugin-client-only
commit: ""
base: 4bbe69be3f9d7ffce63a09971d988a10d30df9eb
scope: packages/server,packages/desktop,packages/test-support,plugins,.trellis/spec,docs,.env.example
diff: sha256:3ae8aad7ba79b3a7f0e08444f6941a9b816051b757847b19f0618239901e86c3
---
# Quality Check

Result: PASS（单测、格式、静态残留审计通过；真实 WitOps 登录与 Windows 打包未验证）

本任务为 fullstack 复杂任务，主会话按 `trellis-check` 的检查项做 inline 自查；未派独立检查子代理，归档前由任务所有者以 `meta.check_override` 记录授权。

## Scope and contracts

- 插件核心只保留 client 本机宿主：删除 `mode`/`standalone`/`team` 分支、`ctx.mode`、`userConfigProvider`、`storeScope`；store 全局；secrets 始终可用。
- Team 插件宿主 `packages/server/team/plugins/` 删除；通用 actor/session 迁到 `packages/server/plugins/actor-context.js`、`session-store.js`；Team HTTP 只保留 `/api/plugins`、`/api/panels` 空响应与 404 兜底。
- 本机 host 提供全能力：actorRef、session、`local-sessions.json` 0600 持久化、可选记住密码、token 过期自动重登、logout 清理。
- `witops-core` 只保留个人工作台 `/panel`；删除 team 面板/team 路由/standalone auth；保留 Agent API，要求面板登录。
- `role`（client/server）未改动；其他 6 个插件 store key 与行为不变。

## Checks

- `yarn test --scope=server`：579 pass / 0 fail。
- `yarn test --scope=desktop`：62 pass / 0 fail（1 skip）。
- `yarn test --scope=plugins`：193 pass / 0 fail（1 skip）。
- `yarn test --scope=web`：164 pass / 0 fail。
- `cargo check`（`packages/desktop/src-tauri`）：通过，仅有既存 unused warnings。
- `npx oxfmt --check` 本次改动 32 个文件：通过。
- `git diff --check`：通过。
- 残留审计：`standalone|ctx.mode|teamMode|mode === 'team'|mode !== 'team'` 在插件核心/本机 host/插件代码中无命中；`plugins/README.md` 仅保留“不再区分 standalone/team”的定位说明。

## Remaining

- 真实 WitOps 账号登录、Agent API 实际领取任务、桌面 secrets pipe 下的“记住密码”自动重登未执行；本机 `/session` 行为由 `packages/desktop/test/local-session.test.js` 覆盖。
- 4401/4402 的 ego 验证见 `implementation-report.md`；Windows release 构建仍受亿赛通 DLP 拦截，未完成安装包验证。
- 未提交前 `task.json.commit` 为空；提交后由 `task.py set-commit` 绑定本检查报告。