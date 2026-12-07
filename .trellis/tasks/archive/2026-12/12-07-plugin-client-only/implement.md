# 执行计划：插件 client-only、删除 Team 宿主、witops-core 个人工作台

## 0. 前置

- [ ] 读完 `prd.md`、`design.md`、`research/standalone-inventory.md`。
- [ ] 用户明确确认 PRD（Phase 1.4 关卡）；未确认前不 `task.py start`、不写代码。
- [ ] 已确认决策：只做 client；删除 Team 插件宿主；witops-core 只保留个人工作台；store 全局；Agent API 保留且要求面板登录；token 持久化 + 可选记住密码。
- [ ] 保留主仓库现有未提交修复：`plugins/witops-core/panel/app.css`、`panel/dialogs/link.js`、`test/panel-link.test.js`；开工前先纳入本任务工作提交，避免和重构混在一起丢失。
- [ ] 代码规范：`.trellis/spec/guides/index.md`；插件测试用 `node:test`。
- [ ] Rust/Tauri 本次不改；实现完成后跑 `cargo check --manifest-path packages/desktop/src-tauri/Cargo.toml`，确认 host 参数/命令未被间接破坏。

## 1. 插件核心：删除 mode/team 能力

### 1.1 Supervisor

- [ ] `packages/server/plugins/supervisor.js`
  - 构造参数删除现有 `mode`、`userConfigProvider`；不新增 `multiUser`、`storeActorContext`、`secretsEnabled`、`reloadable`、`agentSkillsEnabled`；只保留 `actorContext`、`localActor`、`sessionResolver`。
  - 删除 `this.mode` 及全部 `this.mode === 'team'` / `!== 'team'` 分支。
  - `initialize` 删除 `mode`。
  - `requireActor`：actorRef → `actorContext.resolve`；否则 `localActor`。
  - `forwardHttp`：actorRef 存在 → 注入 `payload.actor` / `payload.credential`；不引入 `multiUser` 401 分支。
  - 删除 `storeScope`；store 直接使用原 key。
  - `reloadConfig`、`agent-skills/reconcile`、`secrets/*` 删除 mode 拒绝，始终允许。
  - `userConfig/get` 删除；`run/start` 用 `requireActor`。
  - 注释/错误文案去掉「standalone 模式 / team 模式」。
- [ ] `packages/server/plugins/sdk.js`
  - 删除 `ctx.mode` 默认值与赋值。
  - 删除 `ctx.userConfig` 暴露。
  - 注释改为「本机宿主」。
- [ ] `packages/server/plugins/runtime.js`
  - `createPluginRuntime` 只透传 `actorContext`、`localActor`、`sessionResolver`。
- [ ] `packages/server/plugins/version.js`
  - `allowed = ['desktop']`；拒绝 `standalone`、`server`。
- [ ] `packages/server/test/plugin-supervisor.test.js`
  - 删除 `harness.supervisor.mode='team'`。
  - 覆盖 actorRef 注入、localActor 回退、store 全局、secrets 可用、无 userConfig、run/start。
- [ ] `packages/server/test/plugin-version.test.js`
  - `targets:['server']`、`['mobile']` 被拒；`['desktop']` 通过；不使用 `standalone` 字符串。

**验证**：
```bash
node --test packages/server/test/plugin-supervisor.test.js packages/server/test/plugin-version.test.js
rg -n "ctx\\.mode|teamMode|mode === 'team'|mode !== 'team'|mode\s*=\s*['"]team" packages/server/plugins
```
- 预期 `rg` 无命中。

**回滚点 A**：核心能力提交可独立回滚；此时 Team 宿主尚未删除，但已不再使用 mode。

## 2. 删除 Team 插件宿主 + 迁出 actor/session

### 2.1 迁移通用模块

- [ ] 新增 `packages/server/plugins/actor-context.js`
  - 从 `packages/server/team/plugins/actors.js` 迁移。
  - `teamError`/team `ERROR_CODES` → `appError`/`ERROR_CODES`（`packages/server/plugins/protocol.js`）。
  - 保留 `createActorContext({db,ttlMs,maxEntries,now})`、`issue`、`resolve`、`sweep`、`stop`、`size`。
  - 文案去掉「team 模式」。
- [ ] 新增 `packages/server/plugins/session-store.js`
  - 从 `packages/server/team/plugins/session.js` 迁移。
  - 保留 `DEFAULT_SESSION_TTL_MS`、`DEFAULT_MAX_SESSIONS`、`maskAccount`、`createSessionStore`。
  - `teamError` → `appError`；`INVALID_INPUT` → `INVALID_ARGUMENT`，`ACCOUNT_IN_USE` → `PERMISSION_DENIED`。
  - `db` 可选；本机 `null`。
  - 增加 `persistFile` 可选：load/save `local-sessions.json`；只存 `userId`/`pluginId`/`token`/`account`/`expiresAt`，0600；不存密码。
- [ ] 迁移测试：
  - `team-plugin-actors.test.js` → `plugin-actor-context.test.js`。
  - `team-plugin-session.test.js` → `plugin-session-store.test.js`。
  - 调整导入/错误码断言。

### 2.2 删除 Team 宿主

- [ ] 删除 `packages/server/team/plugins/host.js`、`http.js`、`policy.js`、`settings.js`、`bindings.js`、`registry.js`、`actors.js`、`session.js`（迁移后）。
- [ ] 删除 Team 测试：`team-plugin-host.test.js`、`team-plugin-http.test.js`、`team-plugin-policy.test.js`、`team-plugin-registry.test.js`、`team-plugin-settings.test.js`、`team-plugin-gating.test.js`；`team-client-updates.test.js:24` 的 `pluginAllowlist: []` 字段删除。
- [ ] `packages/server/team/http.js`
  - 删除 `createTeamPluginHost`、`createTeamPluginRoutes`、`createDisabledTeamPluginRoutes` import/调用。
  - 删除 `teamPluginsEnabled` import（`http/context.js` 仍保留 `features.pluginsEnabled:false`）。
  - 删除 `pluginsEnabled`、`pluginHost`、`pluginRoutes`、`pluginHost.start()`。
  - 保留空响应：
    - `GET /api/panels` → `{panels:[]}`
    - `GET /api/plugins` → `{disabled:true,plugins:[]}`
    - 其他 `/api/plugins/*`、插件 SSE → 404 `PLUGIN_DISABLED`
  - 删除 `TRELLIS_TEAM_PLUGINS_ALLOWLIST` 读取/日志。
- [ ] `packages/server/config.js`
  - 删除 `pluginAllowlist` 与 `parsePluginAllowlist`（若不再使用）。
- [ ] 新增 `packages/server/test/server-plugin-disabled.test.js`
  - `/api/plugins` disabled、`/api/panels` 空、`/api/plugins/x` 404、无 `mode` 字段。

**验证**：
```bash
node --test packages/server/test/plugin-actor-context.test.js \
  packages/server/test/plugin-session-store.test.js \
  packages/server/test/server-plugin-disabled.test.js
rg -n "team/plugins|createTeamPluginHost|createTeamPluginRoutes|TRELLIS_TEAM_PLUGINS_ALLOWLIST" packages/server
```
- 预期无 Team 插件宿主引用（测试/文档说明除外）。

**回滚点 B**：Team 宿主删除是独立提交；回滚时 actor/session 迁移也一起回滚。

## 3. 本机 host：local actor/session + 全能力

### 3.1 本地上下文

- [ ] 新增 `packages/desktop/plugin-host/local-context.mjs`
  - `createLocalContext({userInfo, dataDir})`：`localUserId`、`localActor`、`createActorContext({db:null})`、`createSessionStore({db:null, persistFile: path.join(dataDir,'local-sessions.json')})`。
  - `issue(pluginId)`、`sessionResolver(userId, pluginId)`、`stop()`。
- [ ] `packages/desktop/plugin-host/host.mjs`
  - 构造 `localContext`；`createPluginRuntime` 传 `actorContext`、`localActor`、`sessionResolver`。
  - `shutdown()` 调 `localContext.stop()`。

### 3.2 `/session`

- [ ] 新增 `packages/desktop/plugin-host/local-session.mjs`
  - `handleLocalSession({pluginId,method,body,base,forwardPanel,context})`：
    - GET → `{online,account,expiresAt,source,remember,rememberSupported}`；token 过期且记住密码时先 `restoreRemembered`。
    - POST → 校验 → issue actorRef → forward `/session/open` → `sessions.create` → `remember` 时写 `host/witops-core-session` → `{online,account,expiresAt,remember}`；错误透传。
    - DELETE → `revokeUser` + 清记住密码 → `{online:false}`。
- [ ] `host.mjs` secret 前缀分支在 `forwardPanel` 前拦截 `subPath === 'session'`；`/api/plugins/<id>/session` 复用；`/internal/plugins/:id/request` 的 `/session` 也转给 host handler。

### 3.3 转发

- [ ] `forwardPanel` 增加 `{actorRef,anonymous}` 参数，传给 `supervisor.forwardHttp`。
- [ ] secret 前缀分支：
  - `/panel`、`/panel/*` → anonymous。
  - `/app/*`、`/session/open` → `localContext.issue(pluginId)` + 非 anonymous。
  - `/agent/*` → `handleAgentApi`；有在线 session 时补 actorRef；否则 anonymous。
  - `/internal/plugins/:id/request` → actorRef + 非 anonymous；若 path 是 `/session` 或 `/session/...`，转给 host session handler；`/asset` anonymous。
- [ ] `/internal/panels` 返回 `plugin.json` 的 panel（witops-core 只有一个）。

### 3.4 测试

- [ ] `packages/desktop/plugin-host/test/local-session.test.js`
  - GET 未登录/POST 成功/GET online/DELETE 撤销。
  - POST `remember:true` 写 secrets；token 过期时 GET 自动重登；DELETE 清 secrets。
  - host 重启从 `local-sessions.json` 恢复 token，不要求重新登录。
  - 缺字段 400；插件 401 透传；插件未运行 503。
- [ ] `packages/desktop/plugin-host/test/local-context.test.js`
  - userId 解析、displayName、sessionResolver、stop。
- [ ] 转发测试（若 host 可注入 fake supervisor）：`/app/*` actorRef、`/panel/*` anonymous、`/session/open` actorRef、`/agent/*` 有 session 注入、`/internal/plugins/:id/request` 的 `/session` 被 host 拦截。

**验证**：
```bash
node --test packages/desktop/plugin-host/test/local-session.test.js \
  packages/desktop/plugin-host/test/local-context.test.js
```

**回滚点 C**：host session 路由独立；回滚后 witops-core 的 host-auth 也必须回滚（否则插件需要 credential 而 host 不提供）。

## 4. witops-core：个人工作台

### 4.1 会话

- [ ] `plugins/witops-core/server/services/core.js`
  - 删除 `createSession` import、`teamMode`。
  - `const session = createHostSession({ctx, client})`。
  - `cacheScope()` 始终 `user:<actor>`；无 actor 返回 `null`。
  - `registerPanelRoutes(ctx,{asset})`；`routesApi` 删除 `teamMode`。
  - `authMode: session.mode` 改 `'host'`（`core.js:1129` 启动日志同改）。
  - `team-view.js` 的共享 normalizer 迁到 `task-normalize.js` 后，`core.js:20` 改为 import `normalizeTasks`；`normalizeProjectTasks` 继续委托。
- [ ] 新增 `plugins/witops-core/server/services/task-normalize.js`
  - 从 `team-view.js` 迁入 `rowsOf`、`kindOf`、`normalizeTeamTask`、`normalizeTeamTasks` 及内部 helper；导出名改为 `normalizeTask`、`normalizeTasks`。
  - `normalizeTeamTasks` 仍被工作台 `/item-detail`、`loadGroupStoryIndex` 使用，不能删除。
- [ ] `team-auth.js` → `host-auth.js`；`createTeamSession` → `createHostSession`。
  - `status()` 删除 `mode:'team'`，`source:'host'`。
  - `login` 日志去掉 `mode:'team'`。
  - `hasStoredPassword`/`hasStoredSession` 返回 `false`（持久化由宿主负责，插件不读 secrets）。
  - `ensureToken` 只读 `ctx.currentCredential()`；无宿主 session 抛「请先在面板登录」。
- [ ] `resolveAuthMode` 从 `auth.js` 迁入 `host-auth.js`；`core.js:77` 继续用。
- [ ] 删除 `server/services/auth.js`；清理 import。

### 4.2 路由/面板

- [ ] `server/routes/index.js`
  - 删除 `teamMode` 解构与 `if (teamMode)` 包裹。
  - 保留 `/session/open`、`/auth`、工作台路由。
  - 删除 team 路由 `/project-space`、`/project-tasks`、`/children`、`/users`、`/iterations`。
  - 删除插件 `/session`、`/login`、`/logout`。
  - 删除 `team-view.js` import（`buildTaskFilters`/`groupByRequirement`/`sanitizePreferences` 随 team 路由删除）。
  - `authMode: session.mode` 改 `'host'`。
  - `routes/index.js:275` 注释“team 下 ctx.store 已按用户分区”改为“本机宿主单用户，面板偏好落服务端 store”。
- [ ] `server/routes/panel.js`
  - 删除 `teamMode` 与 `team.html` 分支；`GET /panel` 始终 `index.html`。
  - 只注册工作台资源；删除 `views/team.js` 资源。
- [ ] `plugin.json`
  - 只保留一个 panel `/panel`；版本 `2.2.0` → `2.3.0`。
- [ ] 删除：
  - `panel/team.html`
  - `panel/views/team.js`
  - `server/services/team-view.js`（共享 normalizer 迁到 `task-normalize.js` 后）
  - `test/team-routes.test.js`
- [ ] `test/team-view.test.js` 拆分：normalizer 用例迁 `test/task-normalize.test.js`；team 专用用例（`groupByRequirement`/`buildTaskFilters`/`sanitizePreferences`）删除。

### 4.3 工作台登录

- [ ] `panel/index.html`：保留“记住密码” checkbox；提示改为“不勾选时密码不保存；勾选后由本机宿主加密保存，用于 token 过期后自动重登”。
- [ ] `panel/core/events.js`
  - 登录 `bridge.post('/session',{account,password,remember})`；`remember` 取 checkbox。
  - 退出 `bridge.delete('/session')`；`state.auth={online:false,account:null}`。
- [ ] `panel/views/dispatch.js:11`：`state.auth = await bridge.get('/session')`。
- [ ] `panel/core/helpers.js:34-38`：删除 `auth.mode === 'token'`；按 `auth.online`/`auth.account` 显示；用 `auth.remember` 回填 checkbox，`auth.rememberSupported === false` 时禁用。
- [ ] `panel/app.css:92`：注释“standalone 面板”改为“工作台面板”。
- [ ] 保留 `panel/dialogs/link.js:234`、`panel/app.css:297` 修复。

### 4.4 测试

- [ ] 删除 `test/team-routes.test.js`；`test/team-view.test.js` 拆分 normalizer 用例到 `test/task-normalize.test.js`；新增 `test/host-session.test.js`
  - `POST /session/open` 成功；`GET /auth` 无 mode；无宿主 credential 时 `ensureToken` 抛错。
  - `/panel` 返回 index.html；`/panel/team` 404。
- [ ] `test/index.test.js`
  - `/auth` 去 mode；删除 `/login`、`/logout`、插件 `/session` 用例；`/panel` 始终 index.html。
- [ ] `test/accounts-integration.test.js:120`
  - `/login` 改 `/session/open` 或删除。
- [ ] `test/panel-link.test.js`
  - 保留；可选加 `td.ops` CSS 断言。

**验证**：
```bash
yarn test --scope=plugins --file=witops-core
rg -n "standalone|teamMode|ctx\\.mode|team-auth|createTeamSession|team-view|team-routes" plugins/witops-core
```
- 预期插件代码无命中（测试 fixture 逐条说明）。

**回滚点 D**：本步后浏览器客户端依赖 host `/session`；与步骤 3 一起回滚。

## 5. Agent API

- [ ] `server/services/create-workitems.js`
  - `statusRoute` 的 `session.status()` 现在返回 host 状态；无 mode。
  - `hasStoredPassword`/`hasStoredSession` 来自 `host-auth`，均为 false；`hasConfiguredCredential` 分支保留，但 `ensureToken` 只读宿主 credential；无宿主 session 时 catch + hint。
  - `create`/`link` 的 `session.ensureToken()` 无宿主 session 抛 `CREDENTIALS_MISSING`。
- [ ] `packages/desktop/plugin-host/host.mjs`
  - `/agent/*` 有在线 session 时补 actorRef；否则 anonymous。
  - host agent token 校验不变；`plugin-agent-api.json` 不变。
- [ ] `witops-workitem` skill 文档保持“认证缺失时让用户打开面板登录”；不改 CLI 协议。
- [ ] 测试/手工：
  - 面板登录后 CLI `status` → `ready:true`。
  - 未登录 `status` → `ready:false` + hint；`create` → `CREDENTIALS_MISSING`。
  - Agent API 不主动触发登录；只用已有 host session。

## 6. 其他插件审计

- [ ] `rg -n "ctx\\.mode|teamMode|mode === 'team'|mode !== 'team'|mode\s*=\s*['"]team" plugins` 确认只有 witops-core（改后无）。
- [ ] `rg -n -i "standalone" plugins packages/server/plugins packages/desktop/plugin-host packages/server/plugin-ui packages/test-support/fixtures/plugins` 确认 witops-core 待删项、`plugins/README.md` 更新后无命中。
- [ ] 核查结论：`a2a-intake`、`accounts-core`、`acp-dispatch`、`jenkins-ops`、`scenario-copilot`、`witops-workbench` 无 standalone/ctx.mode/teamMode；域内 `mode`（大纲保存、requirement mode）保留，不改。
- [ ] `rg -n "ctx\\.userConfig" plugins packages` 确认无使用（删除 SDK 后）。
- [ ] `rg -n "ctx\\.secrets|ctx\\.store" plugins` 对照：本机 store 全局、secrets 可用。
- [ ] 跑各插件测试：`accounts-core`、`jenkins-ops`、`scenario-copilot`、`a2a-intake`、`acp-dispatch`、`witops-workbench`。
- [ ] 确认本机 store key 不变（现有数据或单测断言）。
- [ ] 确认 Agent API 的 `witops-workitem` skill 仍能读 `plugin-agent-api.json`。

**验证**：
```bash
yarn test --scope=plugins
```

## 7. 文档与清理

- [ ] `plugins/README.md`：删除“standalone 模式已降级”叙述，改为“插件只运行在 client 本机宿主；witops-core 是个人工作台；Agent API 需面板登录”。
- [ ] `.trellis/spec/backend/plugin-runtime.md`：同步删除 Team 插件宿主/standalone 叙述，改为 client 本机宿主。
- [ ] `rg -n -i "standalone" packages/server/plugins packages/server/test/plugin-*.test.js packages/desktop/plugin-host packages/server/plugin-ui packages/test-support/fixtures/plugins plugins` 清理（历史产品文档/归档任务/`packages/test-support/artifacts/plugin-ui.md` 除外）。
- [ ] 确认 `packages/server/team/plugins` 目录已删除；`packages/server/team/http.js` 无 Team 插件引用。
- [ ] `.worktree` 文档为本地忽略文件，不纳入提交。

## 8. 端到端验证

- [ ] 单测：
  ```bash
  yarn test --scope=plugins --file=witops-core
  yarn test --scope=server --file=plugin-supervisor.test.js
  yarn test --scope=server --file=plugin-actor-context.test.js
  yarn test --scope=server --file=plugin-session-store.test.js
  yarn test --scope=server --file=plugin-http.test.js
  yarn test --scope=desktop --file=local-session.test.js
  ```
- [ ] 本机 host API e2e：
  - `GET /session` → `{online:false}`；`POST /session` 测试账号 → `{online:true}`；`GET /app/...` → 200；`DELETE /session` → `{online:false}`；再 `GET /app/...` → 401 `CREDENTIALS_MISSING`。
  - 记录到 `{TASK_DIR}/api-e2e-report.md`；无法登录真实 WitOps 时写明未验证原因。
- [ ] 浏览器客户端手工/ego：
  - 插件列表只有“WitOps 任务”一个面板。
  - 工作台：登录 → 项目/任务 → 关联弹窗切换项目 → select 保持、请求带新 `repositoryId`、列表更新。
  - 操作列按钮垂直居中（52px 行 offset ≈ 0）。
  - 重启 host 后 token 自动恢复、不需要重新登录；token 过期且勾选记住密码时自动重登；退出登录后清除。
  - 证据写入 `{TASK_DIR}/e2e-report.md` 或 `check-report.md`。
- [ ] Agent API：
  - 面板登录后 CLI `status` ready；未登录提示面板登录。
- [ ] `oxfmt --check` 改动文件。
- [ ] 残留审计：`rg -n -i "standalone|ctx\.mode|teamMode|mode === 'team'|mode !== 'team'|mode\s*=\s*['"]team|mode:\s*['\"]team" packages/server/plugins packages/server/test/plugin-*.test.js packages/desktop/plugin-host packages/server/plugin-ui packages/test-support/fixtures/plugins plugins` 无命中。

## 9. 提交与收尾

- [ ] 把本任务目录 `.trellis/tasks/12-07-plugin-client-only/` 纳入工作提交（`task.json`、`prd.md`、`design.md`、`implement.md`、`research/`、jsonl、报告）。
- [ ] 工作提交后再 `task.py archive`；归档提交只应记录任务目录改名（`.trellis/tasks/<dir>` → `.trellis/tasks/archive/YYYY-MM/<dir>`）。
- [ ] 不调用 `add_session.py`（本任务已建 Trellis 任务，按 archive 链路执行）。

## 10. 风险检查清单

- [ ] 本机 store 全局，6 个插件 key 未变。
- [ ] `/app/*`、`/session/open` 带 actorRef；`/panel/*` anonymous；`/agent/*` 有 session 注入。
- [ ] `witops-core` 只有一个 panel；team.html/views/team.js/team-view.js/team 路由删除。
- [ ] `auth.js` 删除；`host-auth.js`/`createHostSession` 命名完成；`/login`/`/logout`/插件 `/session` 删除。
- [ ] token 持久化文件 0600；记住密码只在宿主 secrets；logout 清除两者。
- [ ] `packages/server/team/plugins` 删除；actor/session 迁移到 `packages/server/plugins`。
- [ ] `/api/plugins` disabled 空响应；`/api/panels` 空；其他 404。
- [ ] Agent API 面板登录后可用；未登录提示明确。
- [ ] 两个既有修复未被覆盖。
- [ ] 其他 6 个插件无 standalone/ctx.mode/teamMode；仅域内 mode 保留。
- [ ] `role` 相关文件无改动。


## 11. 实施结果（2026-12-07）

- 插件核心：`PluginSupervisor` 删除 `mode`/`userConfigProvider`/`storeScope`，改为 `actorContext` + `localActor` + `sessionResolver`；store 全局；secrets 始终可用；`initialize` 不再下发 `mode`；`ctx.mode` 删除；manifest `targets` 只允许 `desktop`。
- Team 宿主：`packages/server/team/plugins/` 全部删除；`packages/server/team/http.js` 只保留 `/api/plugins` 与 `/api/panels` 空响应，其余插件端点 404；`packages/server/config.js` 删除白名单/`pluginsDisabled`。
- 通用迁移：`packages/server/plugins/actor-context.js`、`packages/server/plugins/session-store.js`；session store 支持 `local-sessions.json` 0600 持久化。
- 本机 host：`host.mjs` 注入 actor/session，新增 `local-session.mjs`（GET/POST/DELETE `/session`、可选记住密码、token 过期自动重登）；`build.rs` 嵌入 `local-session.mjs`。
- witops-core：`host-auth.js`、`task-normalize.js`；删除 standalone auth、team-auth、team-view、team 面板、team 路由；只保留个人工作台 `/panel`；Agent API 保留，需面板登录。
- 文档：`plugins/README.md`、`.trellis/spec/backend/plugin-runtime.md`、`docs/team-operations.md`、`.env.example` 已同步 client-only。

验证：
- `yarn test --scope=server`：579 pass / 0 fail。
- `yarn test --scope=desktop`：62 pass / 0 fail（1 skip）。
- `yarn test --scope=plugins`：193 pass / 0 fail（1 skip）。
- `yarn test --scope=web`：164 pass / 0 fail。
- `cargo check`（`packages/desktop/src-tauri`）通过，仅有既存 unused warnings。
- `yarn test` 全量：866 pass / 16 fail，16 个均为 `scripts/test/trellis-kit.test.js` 调用 `python` 时 `spawnSync python ENOENT`，与本次插件改造无关。
- `npx oxfmt --check` 本次改动的 JS/MJS/JSON/HTML 文件通过。
- 未执行真实 WitOps 登录与浏览器 e2e；本机 host `/session` 行为由 `packages/desktop/test/local-session.test.js` 覆盖。
