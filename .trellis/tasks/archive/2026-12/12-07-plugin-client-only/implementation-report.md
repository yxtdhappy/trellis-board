# 实施报告：插件 client-only

- 任务：`12-07-plugin-client-only`
- 日期：2026-12-07
- 状态：代码已实施，单测通过；真实 WitOps 登录 / 浏览器 e2e 未执行

## 1. 实施内容

### 1.1 插件核心

- `packages/server/plugins/supervisor.js`
  - 删除 `mode`、`userConfigProvider`、`loadFromEntries`、`storeScope`。
  - 新增 `actorContext`、`localActor`、`sessionResolver`；`requireActor()` 优先解析 `actorRef`，否则回退本机 actor。
  - `forwardHttp()` 不再要求 `anonymous`；有 `actorRef` 时解析并注入 actor/credential，credential 含 `witopsUserId`。
  - store 直接使用原 key；`secrets/*`、`reloadConfig`、`agent-skills/reconcile` 不再按 mode 拒绝。
- `packages/server/plugins/sdk.js`：删除 `ctx.mode` 默认值与 initialize 赋值。
- `packages/server/plugins/version.js`：manifest `targets` 只允许 `desktop`。
- 新增 `packages/server/plugins/actor-context.js`：actor 签发/反解、插件绑定、60s TTL、2000 条上限。
- 新增 `packages/server/plugins/session-store.js`：会话缓存、账号占用、0600 `local-sessions.json` 持久化、重启恢复。

### 1.2 Team 插件宿主

- 删除 `packages/server/team/plugins/` 全部文件与对应 8 个测试。
- `packages/server/team/http.js`：不再创建 Team 插件宿主；`GET /api/plugins` 返回 `{disabled:true,plugins:[]}`，`GET /api/panels` 返回 `{panels:[]}`，其余插件端点 404 `PLUGIN_DISABLED`。
- `packages/server/config.js`：删除 `pluginAllowlist`、`parsePluginAllowlist`、`pluginsDisabled`。
- `packages/server/test/team-client-updates.test.js`：删除白名单/关闭字段断言。

### 1.3 本机 host

- `packages/desktop/plugin-host/host.mjs`
  - 创建本机 `localActor`、`actorContext`、`sessionStore`（`<dataDir>/local-sessions.json`）。
  - `/s/<secret>/<plugin>/app/*`、`session/*`、`/session/open` 签发 `actorRef`；`/panel/*` 不带 actor。
  - `/agent/*` 在本机会话在线时注入 actorRef；`/internal/plugins/:id/request` 的 `/session` 走 host session handler。
  - shutdown 停止 actor/session。
- 新增 `packages/desktop/plugin-host/local-session.mjs`
  - `GET /session`：读取 host session；token 缺失时用记住的密码自动重登。
  - `POST /session`：调插件 `session/open` 换 token，写 host session；`remember` 时写宿主 secrets。
  - `DELETE /session`：撤销 session 并删除记住的密码。
  - 自动重登只在 401/403 时清密码；插件离线/5xx 保留。
- `packages/desktop/src-tauri/build.rs`：把 `local-session.mjs` 加入嵌入资源。

### 1.4 witops-core

- 新增 `server/services/host-auth.js`（原 `team-auth.js`）：只读 `ctx.currentCredential()`，`status.source='host'`，新增 `state` getter 兼容 dispatch。
- 新增 `server/services/task-normalize.js`（原 `team-view.js` 共享归一化）：`normalizeTask`/`normalizeTasks`。
- 删除 `server/services/auth.js`、`team-auth.js`、`team-view.js`、`panel/team.html`、`panel/views/team.js`、team 路由与 `test/team-routes.test.js`、`test/team-view.test.js`。
- `core.js`：始终 `createHostSession`；删除 `teamMode`；缓存按 actor 分区；只注册工作台面板。
- `routes/index.js`：删除 `/project-space`、`/project-tasks`、`/children`、`/users`、`/iterations`、`/prefs` 与插件 `/session`、`/login`、`/logout`；保留 `/session/open`、`/auth`、工作台路由。
- 面板：登录/退出改走宿主 `/session`；登录提示改为“不勾选不保存密码；勾选后宿主加密保存，token 过期自动重登”。

### 1.5 文档

- `plugins/README.md`、`.trellis/spec/backend/plugin-runtime.md`、`docs/team-operations.md`、`.env.example` 同步 client-only，删除 Team 白名单/服务端插件宿主叙述。

## 2. 验证

| 命令 | 结果 |
| --- | --- |
| `yarn test --scope=server` | 579 pass / 0 fail |
| `yarn test --scope=desktop` | 62 pass / 0 fail（1 skip） |
| `yarn test --scope=plugins` | 193 pass / 0 fail（1 skip） |
| `yarn test --scope=web` | 164 pass / 0 fail |
| `cargo check`（`packages/desktop/src-tauri`） | 通过，仅有既存 unused warnings |
| `yarn test` 全量 | 866 pass / 16 fail；16 个均为 `scripts/test/trellis-kit.test.js` 调用 `python` 时 `spawnSync python ENOENT`，与本次改造无关 |
| `npx oxfmt --check` 本次改动 JS/MJS/JSON/HTML | 通过 |

## 3. 4401/4402 ego 验证

- 4401（`.worktree/trellis-board-dev`，commit `049993ba`）插件宿主 4517：`/internal/panels` 只返回 `witops-core` 一个面板，无 team 面板；`/internal/plugins` 7 个插件均 running。
- 4401 个人工作台直连 `/local-plugin/s/dev-local-plugin-secret/witops-core/panel`：
  - 关联项目切换（mock bridge）：`repo-a` → `repo-b` 后 select 保持 `repo-b`，请求变为 `repositoryId=repo-b`，任务行仍为 1。
  - 操作列：注入 52px mock 行后 `vertical-align=middle`，按钮中心偏移 `0.25px`。
- 4402（`.worktree/trellis-board-team`，commit `3c335f10`）使用本机已登录 admin 会话（`localhost:4402`，base path `/weint-spec-board`）：
  - `/api/plugins` → `200 {"disabled":true,"plugins":[]}`
  - `/api/panels` → `200 {"panels":[]}`
  - `/api/plugins/witops-core`、`/api/events` → `404 PLUGIN_DISABLED`
- 4401 的 Team 页面仍需要 4401 自己的会话；4402 的 admin cookie 作用域是 `/weint-spec-board`，不能直接复用到 4401 的根路径，因此 4401 的完整看板登录页未作为测试入口，改用直连插件面板验证插件代码。
- 未验证：真实 WitOps 登录后的数据、Agent API 实际领取任务、桌面 secrets pipe 下的“记住密码”自动重登。

## 4. 风险
- `witops-core` 的 `authStatus()` 仍保留 `hasConfigPassword`/`hasStoredPassword` 等兼容字段，但恒为 false；面板已改用 `/session`。
- `packages/server/team/http/common.js` 的 `teamPluginsEnabled()` 仍作为 `features.pluginsEnabled=false` 的兼容常量存在。
- `TRELLIS_PLUGINS_DISABLED=1` 仍作为本机 host 的故障开关保留，不是 Team 白名单。
