# 插件 client-only：去 standalone/team、删除 Team 宿主、witops-core 个人工作台

## Goal

把插件机制收敛为**只在 client 角色运行**的一套实现：

- 插件核心、SDK、清单、插件代码里不再有 `mode` / `standalone` / `team` 运行模式，也不再有 `ctx.mode`、`teamMode`、`mode:'team'` 分支。
- `role`（`server` / `client`）保持不变，仍只决定页面/宿主/传输；插件代码不读 role。
- 删除 Team 插件宿主（`packages/server/team/plugins/`），把本机 host 需要的通用 actor/session 能力迁到插件核心；server 端插件管理后续重做，本次只保留“插件机制关闭”的空响应。
- `witops-core` 定位为 **client 中供个人使用的工作台**：查看自己的 WitOps 任务、关联 Trellis 任务、派发、完成 Trellis 闭环；**不提供 team 视角面板**。
- `witops-core` 删除 standalone 账号密码/session、`/login`、`/logout`、插件自己的 `/session`、team 面板和 team 专用路由；统一走宿主 session。
- 本机 host 提供全能力：本地 actor/session、`/session`、`/app/*` 的 actorRef/credential、secrets、热重载、Agent skill 安装；store 保持全局。
- Agent API 保留，要求先在面板登录；本机 host 有 session 时注入平台 token，否则返回 `CREDENTIALS_MISSING` / 面板登录提示。
- 其他插件不改业务代码；store 全局、secrets 可用、行为与现状一致。
- 保留两个已修复问题：关联 Trellis 任务切换项目、操作列按钮垂直居中。

## Background

- 浏览器客户端（`role=client`）通过本机 plugin-host 加载插件面板；插件面板与插件请求都走本机宿主，不依赖 Team 服务端。
- 本机 host 调 `createPluginRuntime` 时没有传 `mode`，`PluginSupervisor` 默认 `standalone`，`witops-core` 因此走 `createSession` + `index.html`。
- 用户已明确：
  - `standalone` 概念整体移除；插件代码不应出现 standalone 分支。
  - 存在 `role`（`server|client`），role 与 team/standalone 是不同概念；清理不能影响 role。
  - `witops-core` 是 client 中供个人使用的工具，查看个人 WitOps 任务并完成 Trellis 闭环，**不需要 team 视角 panel**。
  - team 概念约等于废弃；现在只考虑 client 插件；server 端后续重新整理。
  - 删除 Team 插件宿主；Agent API 保留，要求面板登录。
- 当前 `witops-core` 仍以 `teamMode` 二选一：standalone 走 `auth.js` + `index.html`，team 走 `createTeamSession` + `team.html`；team 路由只在 team 模式注册。
- 当前 Team 插件宿主仍有一套独立的 `packages/server/team/plugins/`（host/http/policy/settings/bindings/registry/actors/session），与 client-only 目标冲突。
- 当前本机 host 没有 actor/session；`/app/*` 全部 anonymous，插件拿不到宿主 credential。
- 当前 `witops-core` 工作台登录/退出/状态仍走插件 `/login`、`/logout`、`/auth`；`index.html` 有“记住密码”。
- 当前两个修复落在工作台：`panel/dialogs/link.js:234` 切换项目失效、`panel/app.css:297` 操作列顶部对齐。

## Requirements

### R0 Rust/Tauri 影响评估（调研结论）

- **本次不修改 Rust/Tauri 源文件**；role 注入、插件宿主生命周期、Tauri 命令、面板 URL 重写、CSP 均无需调整。
- 依据：
  - `packages/desktop/src-tauri/src/main.rs:1207` 只注入 `window.__TRELLIS_ROLE__ = 'client'`；role 不变。
  - `packages/desktop/src-tauri/src/plugin_host.rs` 启动 host 时传 `--data-dir`、`--user-json`（`userId`/`username`/`serverUrl`）、token/secret/port；不传 `mode`，本机 host 的 local actor/session 用这些信息即可。
  - `plugin_host.rs` 的 `desktop_plugin_request` 是通用 `/api/plugins/<id><path>` 转发；面板 bridge 的 `/session` 也走这条；Rust 不需要新增命令。
  - `desktop_plugin_panels` 只做 `/api/plugins/` → `/s/<secret>/` 重写；删掉 team panel 后仍成立。
  - `plugin_host/assets.rs` 动态嵌入插件文件，无硬编码 team 资源；`tauri.conf.json` CSP 不变。
- 唯一可选改动：若要把桌面用户的 `displayName` 传给 localActor，可在 `plugin_host.rs` 的 `--user-json` 增加 `displayName`；当前可用 `username` 兜底，不列为必改。
- 验证：JS 改动完成后跑 `cargo check --manifest-path packages/desktop/src-tauri/Cargo.toml`（或 `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml plugin_host`），确认 Rust 未被间接破坏；本次不修改 Rust 源文件。

### R1 插件核心去 mode / 去 team

`packages/server/plugins/supervisor.js`：

- 删除构造参数 `mode`、`userConfigProvider`、`this.mode` 和所有 `this.mode === 'team'` / `!== 'team'` 分支；不引入 `multiUser`、`storeActorContext`、`secretsEnabled`、`reloadable`、`agentSkillsEnabled` 这些双模式开关；只保留 `actorContext`、`localActor`、`sessionResolver`。
  - store 始终全局，不再有 `user:<id>:` 前缀。
  - secrets 始终可用（本机 host 有 secretsStore 或 secrets 文件）。
  - 热重载、本机 Agent skill 安装始终允许。
  - 不再提供 `ctx.userConfig`（当前没有插件使用）。
- 保留 `actorContext`、`localActor`、`sessionResolver`：
  - `requireActor`：有 actorRef 时 `actorContext.resolve`；否则返回 `localActor`（没有则 `null`）。
  - `forwardHttp`：有 actorRef 时解析并注入 `payload.actor` / `payload.credential`；没有 actorRef 时不注入，不因“缺少 actor”直接 401（由本机 host 决定哪些路径签发）。
  - `run/start` 统一 `requireActor`。
- `initialize` 不再下发 `mode`。

`packages/server/plugins/sdk.js`：

- 删除 `ctx.mode` 默认值与赋值。
- 删除 `ctx.userConfig` 暴露（以及 supervisor 的 `userConfig/get`）。
- 注释改为“当前宿主/本机宿主”，不再出现 team/standalone 模式。

`packages/server/plugins/runtime.js`：

- `createPluginRuntime` 只透传 `actorContext`、`localActor`、`sessionResolver`；删除其他模式能力参数。

`packages/server/plugins/version.js`：

- `targets` 允许值改为 `['desktop']`；拒绝 `standalone`、`server`。现有插件清单均为 `desktop`，无需迁移。

### R2 删除 Team 插件宿主

- 把通用能力迁到插件核心：
  - `packages/server/team/plugins/actors.js` → `packages/server/plugins/actor-context.js`。
  - `packages/server/team/plugins/session.js` → `packages/server/plugins/session-store.js`（含 `maskAccount`）。
  - 迁移时把 `teamError`/team `ERROR_CODES` 改为 `packages/server/plugins/protocol.js` 的 `appError`/`ERROR_CODES`；错误文案去掉“team 模式”。
- 删除 `packages/server/team/plugins/` 其余文件：`host.js`、`http.js`、`policy.js`、`settings.js`、`bindings.js`、`registry.js`。
- `packages/server/team/http.js`：
  - 删除 `createTeamPluginHost`、`createTeamPluginRoutes`、`createDisabledTeamPluginRoutes` import 与调用。
  - 删除 `pluginsEnabled`、`pluginHost`、`pluginRoutes` 参数和 `pluginHost.start()`。
  - 保留“插件机制关闭”的空响应：
    - `GET /api/panels` → `{ panels: [] }`
    - `GET /api/plugins` → `{ disabled: true, plugins: [] }`
    - 其他 `/api/plugins/*`、插件 SSE → 404 `PLUGIN_DISABLED`
  - 删除 `TRELLIS_TEAM_PLUGINS_ALLOWLIST` 读取、日志与 `config.pluginAllowlist`。
- `packages/server/config.js`：删除 `pluginAllowlist` 与 `parsePluginAllowlist`（若不再使用）。
- 删除 Team 插件测试：`team-plugin-host.test.js`、`team-plugin-http.test.js`、`team-plugin-policy.test.js`、`team-plugin-registry.test.js`、`team-plugin-settings.test.js`、`team-plugin-gating.test.js`。
- `packages/server/test/team-client-updates.test.js:24` 的 `pluginAllowlist: []` 配置删除（`pluginAllowlist` 不再存在）。
- `packages/server/team/http.js` 删除 `teamPluginsEnabled` import（`http/context.js` 仍保留 `features.pluginsEnabled:false`）。
- `team-plugin-actors.test.js` / `team-plugin-session.test.js` 迁为 `plugin-actor-context.test.js` / `plugin-session-store.test.js`，导入新路径。
- Web 管理页的 Team 插件 UI（`packages/web/src/api/team-plugins.ts`、`features/admin/PluginsTab.tsx`、`ProjectsTab.tsx`）本次不重做；`/api/plugins` 返回 `disabled:true, plugins:[]` 时页面显示空/禁用即可。服务端插件能力后续重做。

### R3 本机 host 提供 client 全能力

`packages/desktop/plugin-host/host.mjs`：

- 创建本地 actor/session：
  - `localUserId = userInfo.id ?? userInfo.userId ?? 'local'`；`localActor` 含 `userId`、`user.displayName`、`systemAdmin:true`、空 teams/projects。
  - 复用迁移后的 `createActorContext({db:null})`、`createSessionStore({db:null, persistFile: path.join(dataDir,'local-sessions.json')})`。
  - `sessionResolver(userId, pluginId)` 返回 `sessions.entryOf(userId, pluginId)`。
  - session 持久化：`local-sessions.json`（0600）只存 `userId`/`pluginId`/`token`/`account`/`expiresAt`；host 重启自动恢复，不存密码。
- `createPluginRuntime` 传 `actorContext`、`localActor`、`sessionResolver`；不再传 mode/其他开关。
- 新增 `GET/POST/DELETE /session`（`/s/<secret>/<pluginId>/session` 与 `/api/plugins/<id>/session` 都可用）：
  - `GET` → `{ online, account, expiresAt, source, remember, rememberSupported }`；未登录 `{ online:false, account:null }`。
    - 若 token 已过期且存在“记住密码”，用宿主 secrets 中的账号/密码重新 `POST /session/open`，成功后恢复 session；失败则清掉记住密码并返回未登录。
  - `POST {account,password,remember}` → 插件 `POST /session/open` 换 token；成功后 `sessions.create(...)`；密码只在这一次请求中出现。
    - `remember === true` 且宿主有 secrets：把 `{account,password}` 加密写入 `host/witops-core-session`；否则删除该 secret。
  - `DELETE` → `sessions.revokeUser(...)` 并删除 `host/witops-core-session`，返回 `{ online:false }`。
  - `rememberSupported = Boolean(secretsStore)`；无 secrets 的宿主禁用“记住密码”，token 持久化仍可用。
- 转发：
  - `/panel`、`/panel/*`：anonymous。
  - `/app/*`、`/session/open`：签发 actorRef，`anonymous:false`。
  - `/agent/*`：本机有在线 session 时签发 actorRef；否则 anonymous（插件返回 `CREDENTIALS_MISSING`/面板登录提示）。
  - `/internal/plugins/:id/request`：签发 actorRef，`anonymous:false`；若 `path === '/session'` 或 `/session/...`，转给 host session handler，不落到插件；`/internal/plugins/:id/asset` anonymous。
- 本机 store 仍全局；不迁移其他 6 个插件数据。
- `shutdown()` 调用 `localActors.stop()` / `localSessions.stop()`；持久化文件保留。

### R4 witops-core 个人工作台

**会话**

- `server/services/core.js`：
  - 删除 `createSession`、`teamMode`。
  - 唯一 `createHostSession({ctx, client})`（由 `team-auth.js` 重命名/改造）。
  - `cacheScope()` 始终 `user:<ctx.currentActor().userId>`；无 actor 返回 `null`。
- `server/services/auth.js` 删除；`resolveAuthMode` 迁到 `host-auth.js`（或 `util.js`），`core.js:77` 继续归一 `credentials.mode`。
- `server/services/team-auth.js` → `host-auth.js`；`createTeamSession` → `createHostSession`：
  - `status()` 删除 `mode:'team'`，`source:'host'`。
  - `login` 日志去掉 `mode:'team'`。
  - `hasStoredPassword`/`hasStoredSession` 返回 `false`（密码/会话持久化由宿主负责，插件不读 secrets）。
  - `ensureToken` 只读 `ctx.currentCredential()`；无宿主 session 时抛“请先在面板登录”。

**路由**

- `server/routes/index.js`：
  - 删除 `teamMode` 解构和 `if (teamMode) { ... }` 包裹。
  - 保留 `POST /session/open`、`GET /auth`、工作台路由（`/projects`、`/mine`、`/trellis-tasks`、`/manual-link`、`/link`、`/dispatch`、`/preview`、`/filters`、`/prefs`、`/credentials`、`/refresh`、`/sync` 等）。
  - 删除 team 专用路由：`/project-space`、`/project-tasks`、`/children`、`/users`、`/iterations`。
  - 删除插件自己的 `GET/POST/DELETE /session`、`POST /login`、`POST /logout`；`/session` 由宿主拦截。
  - `authMode: session.mode` 改为 `authMode:'host'`（`routes/index.js:552` 与 `core.js:1129` 启动日志都改）。
- `server/routes/index.js:275` 注释“team 下 ctx.store 已按用户分区”改为“本机宿主单用户，面板偏好落服务端 store”。
- `panel/app.css:92` 注释“standalone 面板”改为“工作台面板”。
- `server/routes/panel.js`：
  - 删除 `teamMode` 参数与 `team.html` 分支；`GET /panel` 始终返回 `index.html`。
  - 只注册工作台资源；删除 `views/team.js` 资源。
- `plugin.json`：
  - 只保留一个 panel `{id:'witops-core', title:'WitOps 任务', entry:'/panel', placement:'view', order:25}`。
  - 版本 `2.2.0` → `2.3.0`。

**删除 team 视角代码**

- 删除 `plugins/witops-core/panel/team.html`。
- 删除 `plugins/witops-core/panel/views/team.js`。
- `server/services/team-view.js` **不能整体直接删除**：`normalizeTeamTasks` 仍被工作台 `/item-detail` 与 `loadGroupStoryIndex` 使用。
  - 把共享 normalizer（`rowsOf`、`kindOf`、`normalizeTeamTask`、`normalizeTeamTasks` 及其内部 helper）迁到 `server/services/task-normalize.js`，重命名 `normalizeTeamTask`→`normalizeTask`、`normalizeTeamTasks`→`normalizeTasks`。
  - 删除 team 专用 `groupByRequirement`、`buildTaskFilters`、`sanitizePreferences`、`sortRequirements`、`sortChildren`、`ORPHAN_GROUP_KEY`；随后删除 `team-view.js`。
- 删除 `plugins/witops-core/test/team-routes.test.js`。
- `plugins/witops-core/test/team-view.test.js` 拆分：normalizer 用例迁到 `test/task-normalize.test.js`；`groupByRequirement`/`buildTaskFilters`/`sanitizePreferences` 用例随函数删除。
- `server/services/core.js:20` 改为从 `task-normalize.js` import `normalizeTasks`；`normalizeProjectTasks` 继续委托。
- `server/routes/index.js:4` 删除 `team-view.js` import（team 路由删除后不再使用这些函数）。
- `server/services/team-auth.js` 重命名为 `host-auth.js`；`createTeamSession` 重命名为 `createHostSession`；测试/import 同步。

**工作台**

- `panel/index.html`：保留“记住密码” checkbox；提示改为“不勾选时密码不保存；勾选后由本机宿主加密保存，用于 token 过期后自动重登”。
- `panel/core/events.js`：
  - 登录 `bridge.post('/session', {account,password,remember})`；`remember` 取 checkbox。
  - 退出 `bridge.delete('/session')`；`state.auth={online:false,account:null}`。
- `panel/views/dispatch.js:11`：`state.auth = await bridge.get('/session')`。
- `panel/core/helpers.js:34-38`：删除 `auth.mode === 'token'`；按 `auth.online`/`auth.account` 显示；用 `auth.remember` 回填 checkbox，`auth.rememberSupported === false` 时隐藏/禁用 checkbox。
- 保留 `panel/dialogs/link.js:234` 与 `panel/app.css:297` 修复。

**Agent API**

- 保留 `/agent/*`、`plugin-agent-api.json`、`witops-workitem` skill。
- `agentApi.status` 只认宿主 session：无 token 时提示“请先在 Board 的 WitOps 面板登录，然后重试”。
- `agentApi.create` 走 `session.ensureToken()`；无宿主 session 返回 `CREDENTIALS_MISSING`；Agent API 不主动触发登录。
- 本机 host 的 `/agent/*` 有在线 session 时注入 actorRef/credential；无 session 时 anonymous，由插件返回提示。
- 删除 standalone `auth.js` 后，Agent API 的平台 token 只来自面板登录的宿主 session。

### R5 其他插件

- 其他 6 个插件不改业务代码：`a2a-intake`、`accounts-core`、`acp-dispatch`、`jenkins-ops`、`scenario-copilot`、`witops-workbench`。
- 本机 store 保持全局；`ctx.secrets` 保持可用；`ctx.userConfig` 删除（当前无插件使用）。
- 核查结论：上述 6 个插件无 `standalone`、`ctx.mode`、`teamMode`、`mode:'team'` 运行分支；只有域内 `mode`（如 `witops-workbench` 大纲保存 `mode:'save'|'replace'`、`create-workitems` 的 requirement mode）保留，不属于插件运行模式。
- `plugins/README.md` 删除 standalone/team 模式叙述；`.trellis/spec/backend/plugin-runtime.md` 同步为“插件只运行在 client 本机宿主，Team 插件宿主已删除”。
- `packages/server/plugin-ui`、`packages/test-support/fixtures/plugins` 已核查无 standalone；历史产品文档、归档任务、`packages/test-support/artifacts/plugin-ui.md` 不改。
- 跑各插件测试，确认 store/secrets/Agent API 行为不变。

### R6 数据与安全

- 本机 store 不分区、不迁移；6 个插件现有数据继续可读。
- 旧 standalone `auth.js` 写入的 `session` 键废弃，不读取、不迁移；用户重新登录一次。
- token 持久化到本机 host 的 `local-sessions.json`（0600）；host 重启自动恢复，12h TTL；token 12h 过期时，若勾选“记住密码”，host 用 secrets 中加密保存的账号密码自动重登；平台提前返回 401 时提示重新登录。
- 密码仅在勾选“记住密码”时存宿主 secrets（DPAPI/AES），不写日志、代码或提交；退出登录同时清除 token 与记住密码。
- Agent API host token 保持现状（`plugin-agent-api.json`，0600）；不把 WitOps token 暴露给 Agent。
- 不把 `role` 塞进插件上下文；插件不按 role 分支。

### R7 测试与文档

- 插件核心：
  - `plugin-supervisor.test.js`：删除 mode；覆盖 actorRef 注入、localActor 回退、store 全局、secrets 可用、无 userConfig。
  - `plugin-actor-context.test.js` / `plugin-session-store.test.js`：迁移 Team 测试并改导入/错误码；补 session 持久化 load/save/expiry 用例。
  - `plugin-version.test.js`：`targets:['server']`/`['mobile']` 被拒；`['desktop']` 通过；不使用 `standalone` 字符串。
- 本机 host：
  - `local-session.test.js`：GET/POST/DELETE、缺字段、插件 401/503 透传；POST `remember`、GET 自动重登、DELETE 清除记住密码；host 重启恢复 token。
  - `local-context.test.js`：userId/displayName/sessionResolver/stop。
  - 转发测试：`/app/*` actorRef、`/panel/*` anonymous、`/session/open` actorRef、`/agent/*` 有 session 注入、`/internal/plugins/:id/request` 的 `/session` 被 host 拦截。
- `witops-core`：
  - 删除 `team-routes.test.js`；新增 `host-session.test.js` 覆盖 `/session/open`、`/auth`。
  - `index.test.js`：`/auth` 去 mode；删除 `/login`/`/logout`/插件 `/session`；`/panel` 始终 index.html。
  - `accounts-integration.test.js`：`/login` 改 `/session/open` 或删除。
  - `panel-link.test.js`：保留；可选加 `td.ops` CSS 断言。
- 服务端：
  - 删除 Team 插件测试；新增/保留 `server-plugin-disabled.test.js`：`/api/plugins` disabled、`/api/panels` 空、`/api/plugins/*` 404。
- 文档：
  - `plugins/README.md` 删除 standalone/team 模式叙述，改为“插件只运行在 client 本机宿主；witops-core 是个人工作台；Agent API 需面板登录”。
  - `.trellis/spec/backend/plugin-runtime.md` 同步：删除 Team 插件宿主/standalone 叙述，改为 client 本机宿主。
  - 清理 `team-view.js`/`team-routes.test.js` 等过时注释（文件删除后自然消失）；`routes/index.js:275`、`panel/app.css:92` 的 team/standalone 注释改掉。
- 回归命令：
  ```bash
  yarn test --scope=plugins --file=witops-core
  node --test packages/server/test/plugin-supervisor.test.js \
    packages/server/test/plugin-actor-context.test.js \
    packages/server/test/plugin-session-store.test.js \
    packages/server/test/plugin-store.test.js \
    packages/server/test/plugin-secrets-write.test.js \
    packages/server/test/server-plugin-disabled.test.js
  node --test packages/desktop/plugin-host/test/local-session.test.js \
    packages/desktop/plugin-host/test/local-context.test.js
  ```

## Non-goals

- 不改 `role`（`server|client`）、`VITE_TRELLIS_ROLE`、桌面注入、插件传输选择。
- 不改 Rust/Tauri 源文件；只做 `cargo check` 回归。
- 不重做 server 端插件管理页；本次只删除 Team 插件宿主并保留禁用空响应。
- 不恢复 team 视角 panel、team 路由、standalone 账号密码。
- 不做本机多用户/按用户分区 store。
- 不做无密码自动登录；自动重登仅限用户显式勾选“记住密码”。
- 不重写历史产品 PRD 中的 standalone 叙述；只清理插件机制/插件代码/插件 README。
- 不改变两个已修复问题的行为。

## Constraints

- 插件只运行在 client 本机 plugin-host；server 端插件后续重做。
- `witops-core` 只有一个 panel：工作台 `/panel`；团队总览删除。
- `/app/*`、`/session/open` 必须带 actorRef；`/panel/*` anonymous。
- 本机 store 全局；不能加 `user:<id>:` 前缀，否则 6 个插件数据读不到。
- 不把密码/token 写入代码、日志、提交；token 持久化到本机 host 的 0600 session 文件，密码只在“记住密码”时存宿主 secrets。
- 任务目录 `.trellis/tasks/12-07-plugin-client-only/` 随工作提交；归档提交只记录目录改名。

## Acceptance Criteria

- [ ] `rg "ctx\\.mode|teamMode|mode === 'team'|mode !== 'team'|mode\s*=\s*['"]team|mode:\\s*['\"]team" packages/server/plugins packages/server/test/plugin-*.test.js packages/desktop/plugin-host plugins/*/server plugins/*/index.js` 无命中。
- [ ] `rg -n -i "standalone" packages/server/plugins packages/server/test/plugin-*.test.js packages/desktop/plugin-host packages/server/plugin-ui packages/test-support/fixtures/plugins plugins` 无命中（插件代码/测试/README 全部清理；历史产品文档/归档任务/`packages/test-support/artifacts/plugin-ui.md` 除外）。
- [ ] `rg -n "authMode: session\\.mode|team 下 ctx.store|standalone 面板" plugins/witops-core` 无命中；`authMode` 为 `'host'`。
- [ ] `packages/server/team/plugins/` 删除；`packages/server/plugins/actor-context.js`、`session-store.js` 存在并被本机 host 使用。
- [ ] `packages/server/team/http.js` 不再创建 Team 插件宿主；`/api/plugins` 返回 `{disabled:true,plugins:[]}`，`/api/panels` 返回 `{panels:[]}`，其他 `/api/plugins/*` 404。
- [ ] 本机 host `/session` POST/GET/DELETE 全通；`/app/*` 带 actorRef；`/panel/*` anonymous；`/agent/*` 有 session 时注入。
- [ ] host 重启后 token 自动恢复，不需要重新登录；token 过期且勾选记住密码时自动重登；退出登录清除 token 与记住密码。
- [ ] `witops-core` 只有 `createHostSession`；`auth.js`、`team.html`、`views/team.js`、`team-view.js`、team 路由、`/login`、`/logout`、插件 `/session` 删除。
- [ ] 浏览器客户端只出现“WitOps 任务”一个面板；工作台可登录、加载项目/任务、关联 Trellis 任务切换项目生效、操作列垂直居中。
- [ ] Agent API 在面板登录后可用；未登录返回面板登录提示/`CREDENTIALS_MISSING`。
- [ ] 其他 6 个插件 store/secrets 行为不变；Team 插件宿主测试删除后无残留引用。
- [ ] `yarn test --scope=plugins --file=witops-core` 全绿；插件核心/host 相关 node:test 全绿。
- [ ] `oxfmt --check` 改动文件通过。
- [ ] `role` 相关文件（`role.ts`、`plugin-transport.ts`、桌面注入）无改动。
- [ ] Rust/Tauri 源文件无改动；`cargo check --manifest-path packages/desktop/src-tauri/Cargo.toml` 通过（环境具备时）。

## References

- 调研：`research/standalone-inventory.md`
- 设计：`design.md`
- 执行：`implement.md`
- 关键代码：`packages/server/plugins/supervisor.js:107,154,818,1451-1482,1949-2040`、`packages/server/plugins/sdk.js:250,419`、`packages/server/plugins/runtime.js:65-120`、`packages/server/plugins/version.js:318-324`、`packages/desktop/plugin-host/host.mjs:356,410,755-790,845-846,1030-1080`、`packages/server/team/plugins/*`、`packages/server/team/http.js:23-24,193-220,524-541,624`、`plugins/witops-core/server/services/core.js:7,77,147-166,1071,1103,1129`、`plugins/witops-core/server/services/auth.js`、`plugins/witops-core/server/services/team-auth.js`、`plugins/witops-core/server/services/team-view.js`、`plugins/witops-core/server/routes/panel.js:3,22`、`plugins/witops-core/server/routes/index.js:42-192,361,383-441,552`、`plugins/witops-core/panel/team.html`、`plugins/witops-core/panel/views/team.js`。
