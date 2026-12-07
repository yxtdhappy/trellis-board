# 插件 client-only 调研：去 standalone/team、删除 Team 宿主、witops-core 个人工作台

调研时间：2026-12-07。范围：`plugins/witops-core`、`plugins/*`、`packages/server/plugins`、`packages/desktop/plugin-host`、`packages/server/team/plugins`、`packages/server/team/http.js`、`packages/web/src/lib/role.ts`。

## 1. 现象与用户决策

- 浏览器客户端（`role=client`）通过本机 plugin-host 加载插件面板；插件面板与插件请求都走本机宿主。
- 本机 host 调 `createPluginRuntime` 时没有传 `mode`，`PluginSupervisor` 默认 `mode='standalone'`，`witops-core` 因此走 `createSession` + `index.html`。
- 用户已明确：
  - `standalone` 概念整体移除；插件代码不应出现 standalone 分支。
  - 存在 `role`（`server|client`），role 与 team/standalone 是不同概念；清理不能影响 role。
  - `witops-core` 是 client 中供个人使用的工具：查看个人 WitOps 任务、关联 Trellis、完成闭环；**不需要 team 视角 panel**。
  - team 概念约等于废弃；现在只考虑 client 插件；server 端后续重新整理。
  - 删除 Team 插件宿主。
  - Agent API 保留，要求面板登录；token 持久化 + 可选记住密码，Agent API 不主动登录。
- 当前两个修复（`link.js` 项目切换、`app.css` 操作列居中）落在 `index.html` 工作台面板；直接删面板会让这两个用户可见能力消失。

## 2. role 与 mode 的区别

- `packages/web/src/lib/role.ts`：
  - `RuntimeRole = 'server' | 'client'`。
  - 解析优先级：URL query `role` > `window.__TRELLIS_ROLE__` > `import.meta.env.VITE_TRELLIS_ROLE` > 默认 `server`。
- 桌面注入 `window.__TRELLIS_ROLE__='client'`（`packages/desktop/src-tauri/src/main.rs:1207`）。
- `packages/web/src/api/plugin-transport.ts`：role/client 决定走 Tauri IPC 或本机 `/local-plugin`；服务端走 `/api/plugins`。
- `packages/web/src/lib/plugin-endpoint.ts` 注释：server 走 `/api/plugins`，client 走本机 `/local-plugin`。
- 结论：role 是「页面/宿主/传输」选择器；mode 是「插件运行语义」开关。本任务只删除 mode，不改 role。

## 3. 插件核心 mode 链

- `packages/desktop/plugin-host/host.mjs:356,410`：`createPluginRuntime({...})` 未传 `mode`。
- `packages/server/plugins/runtime.js:98`：构造 `PluginSupervisor` 未传 `mode`。
- `packages/server/plugins/supervisor.js:107`：`mode = 'standalone'` 默认值；`:154` 归一化为 `'team' | 'standalone'`；`:818` initialize 时下发 `mode`。
- `packages/server/plugins/sdk.js:250`：ctx 默认 `mode: 'standalone'`；`:419` `ctx.mode = params.mode === 'team' ? 'team' : 'standalone'`。
- 唯一 team 宿主：`packages/server/team/plugins/host.js:87` `mode: 'team'`，并注入 `actorContext`、`userConfigProvider`、`sessionResolver`。
- 本机 4402 的插件白名单为空：`packages/server/team/http.js:530,624`，默认不装载服务端插件。
- `packages/server/plugins/version.js:318-324`：`targets` 允许 `['desktop', 'server', 'standalone']`；实际所有 `plugins/*/plugin.json` 都是 `["desktop"]`（`witops-workbench` 未写 targets），没有插件使用 standalone。

## 4. 插件核心 mode 分支清单

`packages/server/plugins/supervisor.js`：

- `:107` 默认 `mode='standalone'`；`:154` `this.mode = mode === 'team' ? 'team' : 'standalone'`。
- `:228` `reloadConfig`：`if (this.mode === 'team')` 拒绝热重载。
- `:818` `initialize` 下发 `mode`。
- `:1374` `agent-skills/reconcile`：`if (this.mode === 'team')` 拒绝本机 Agent skill 安装。
- `:1383` `run/start`：`this.mode === 'team' ? this.requireActor(...) : null`。
- `:1451` `userConfig/get`：`if (this.mode !== 'team')` 抛「standalone 模式不支持用户级插件配置」。
- `:1458` `secrets/get`：`if (this.mode === 'team')` 拒绝。
- `:1468` `secrets/set`：同上。
- `:1482` `secrets/delete`：同上。
- `:1949-1953` `requireActor`：`if (this.mode !== 'team') return null`。
- `:1962-1970` `storeScope`：`if (this.mode !== 'team')` 原样 key；否则 `user:<userId>:` 前缀。
- `:2011-2040` `forwardHttp`：仅 `mode === 'team'` 要求 actorRef、注入 actor/credential。

`packages/server/plugins/sdk.js`：

- `:250` ctx 默认 `mode:'standalone'`。
- `:419` `handleInitialize` 设置 `ctx.mode`。
- `:77,84` 注释「team 模式下」需改为「本机宿主」。

`packages/server/plugins/version.js`：

- `:318-324` 允许 `standalone`；本任务删除。

## 5. witops-core 的 standalone/team 分支

- `plugins/witops-core/server/services/core.js:7` `import { createSession, resolveAuthMode } from './auth.js'`。
- `core.js:147` `const teamMode = ctx.mode === 'team'`。
- `core.js:149-152` `teamMode ? createTeamSession(...) : createSession(...)`。
- `core.js:164-166` `if (!teamMode) return 'local'`（standalone 缓存命名空间）。
- `core.js:1071` `registerPanelRoutes(ctx, { asset, teamMode })`。
- `core.js:1103` `teamMode` 传入 `routesApi`。
- `core.js:1129` `authMode: session.mode`。
- `plugins/witops-core/server/services/auth.js` 整个文件是 standalone 账号密码/session 持久化：
  - `PASSWORD_SECRET_KEY`、`ctx.store` 的 `session` 键、`ctx.secrets` 的密码。
  - `resolveAuthMode` 也在这里；它不是 standalone 运行模式，而是 `credentials.mode = 'token'|'password'|'none'`，删除 `auth.js` 前需迁出。
  - 最终决策：`auth.js` 删除；token 由本机 host 的 session store 持久化；密码仅在用户勾选“记住密码”时存宿主 secrets，插件 `host-auth` 不读 secrets。
- `plugins/witops-core/server/services/team-auth.js`：
  - `createTeamSession` 用 `ctx.currentCredential()`。
  - `status()`/返回对象带 `mode:'team'`；`login` 日志带 `mode:'team'`。
  - `hasStoredPassword`/`hasStoredSession` 返回 false。
- `plugins/witops-core/server/services/team-view.js`：不是全部团队专用。`normalizeTeamTasks` 仍被工作台 `/item-detail`、`loadGroupStoryIndex` 使用；把共享 normalizer（`rowsOf`/`kindOf`/`normalizeTeamTask`/`normalizeTeamTasks`）迁到 `server/services/task-normalize.js`，重命名 `normalizeTask`/`normalizeTasks`；team 专用 `groupByRequirement`/`buildTaskFilters`/`sanitizePreferences`/`sort*`/`ORPHAN_GROUP_KEY` 删除，随后删除 `team-view.js`。`test/team-view.test.js` 拆分 normalizer 用例到 `test/task-normalize.test.js`。
- `plugins/witops-core/server/routes/panel.js:3` `asset(teamMode ? 'team.html' : 'index.html')`；`:22` 只有 team 才注册 `views/team.js`。
- `plugins/witops-core/server/routes/index.js:42-192` `if (teamMode) { ... }` 包住 `/session/open`、`/project-space`、`/project-tasks`、`/children`、`/users`、`/iterations`；`:361` `/auth`；`:383-416` 插件自己的 `/session`；`:418-441` `/login`、`/logout`；`:552` `authMode: session.mode`。
- 工作台不使用 team 路由；team 路由只被 `panel/views/team.js` 使用。
- `plugins/witops-core/plugin.json` 只有一个 panel `{id:'witops-core',entry:'/panel',order:25}`；团队总览不是独立 panel，而是 `/panel` 在 team 模式下返回 `team.html`。
- `panel/index.html` 工作台（可写）：关联 Trellis、操作列、派发、同步；登录/退出/状态走插件 `/login`、`/logout`、`/auth`（`panel/core/events.js:36,161`、`panel/views/dispatch.js:11`）；`index.html:41` 有“记住密码”；`helpers.js:34-38` 依赖 `auth.mode === 'token'`。
- `panel/team.html` 团队总览（只读）：`views/team.js:2-8` 明确只做读；`views/team.js:11` 创建 `WitopsDetail` 未传 `linkDialog`，无关联入口；`views/detail.js:16` 支持 `linkDialog`。
- `panel/team.html` 资源路径有坏前缀（`/api/plugins/witops-core/api/plugins/witops-core/panel/views/...`）；工作台资源用 `/api/plugins/witops-core/panel/...`；跨插件 accounts-core widget 用 `/api/plugins/accounts-core/panel/widget/...`；本机 `panelHtml()` 把 `/api/plugins/` 重写成 `/s/<secret>/`。

## 6. Team 插件宿主与删除计划

`packages/server/team/plugins/`：

- `host.js`：`createTeamPluginHost`，`mode:'team'`，装载来源 `plugin_registry`，注入 `actorContext`/`userConfigProvider`/`sessionResolver`。
- `http.js`：`/api/plugins`、`/api/panels`、`/session`、actorRef 转发、`PANEL_ASSET`。
- `policy.js`：插件可见性/团队策略。
- `settings.js`：团队插件配置。
- `bindings.js`：项目绑定。
- `registry.js`：插件注册表。
- `actors.js`：通用 actor 上下文（本机也要用）。
- `session.js`：通用第三方会话缓存（本机也要用）。

`packages/server/team/http.js`：

- `:23-24` import `createTeamPluginHost`/`createTeamPluginRoutes`/`createDisabledTeamPluginRoutes`。
- `:193-220` 插件路由分支（匿名/actor）。
- `:524-541` `pluginsEnabled`、`pluginHost`、`pluginRoutes`。
- `:624` 未启用日志。
- `packages/server/config.js:245` `pluginAllowlist: parsePluginAllowlist(env.TRELLIS_TEAM_PLUGINS_ALLOWLIST)`。

删除计划：

- `actors.js` → `packages/server/plugins/actor-context.js`；`session.js` → `packages/server/plugins/session-store.js`；错误从 `teamError` 改 `appError`。
- 删除 `host.js`/`http.js`/`policy.js`/`settings.js`/`bindings.js`/`registry.js`。
- `team/http.js` 保留空响应：`/api/panels` → `{panels:[]}`，`/api/plugins` → `{disabled:true,plugins:[]}`，其他 `/api/plugins/*` → 404 `PLUGIN_DISABLED`。
- 删除 `pluginAllowlist` 配置与 `TRELLIS_TEAM_PLUGINS_ALLOWLIST` 读取。
- 删除 `team-plugin-*.test.js`；actor/session 测试迁到 `plugin-actor-context.test.js`/`plugin-session-store.test.js`。
- `packages/server/test/team-client-updates.test.js:24` 的 `pluginAllowlist: []` 字段删除；`packages/server/team/http.js` 删除 `teamPluginsEnabled` import（`http/context.js` 仍保留 `features.pluginsEnabled:false`）。

## 7. 本机 host 现状与缺口

- `packages/desktop/plugin-host/host.mjs`：
  - `:356,410` `createPluginRuntime`。
  - `:421` `userProvider: () => parsedUserInfo`。
  - `:755-790` `forwardPanel` 对所有子路径 `anonymous:true`，不传 actorRef。
  - `:845-846` `/internal/panels` 返回 `runtime.panels()`。
  - `:1030-1080` secret 前缀分支。
  - 无 `/session` 路由；无 actor/session。
  - `secretsStore` 在 `TRELLIS_DESKTOP_SECRETS_PIPE=1` 时创建；否则 secrets 文件。
  - `agentToken` 随机 32 字节；`plugin-agent-api.json` 0600；`/agent/*` 校验 Bearer。
- 需要补：
  - `createActorContext`/`createSessionStore`（db:null）。
  - `localActor`（userInfo.id/userId/local）。
  - `/session` GET/POST/DELETE。
  - `/app/*`、`/session/open`、`/internal/*/request` 的 actorRef。
  - `/agent/*` 有 session 时 actorRef。
  - `shutdown()` stop timers。

## 8. 其他插件对 store/secrets/userConfig 的依赖

- `ctx.store`：
  - `a2a-intake/index.js:136,284-340`
  - `accounts-core/server/services/accounts.js:20-30`
  - `acp-dispatch/server/services/dispatch.js:308`
  - `jenkins-ops/server/services/jenkins.js:140,356`
  - `scenario-copilot/server/services/scenario.js:261-538`
  - `witops-workbench/server/services/workbench.js:65-1246`
  - `witops-core/server/services/dispatch.js:104-128`、`create-workitems.js:881-897`、`routes/index.js:275-301`
- `ctx.secrets`：
  - `accounts-core/server/services/accounts.js:44,156,169,177,248`
  - `jenkins-ops/server/services/jenkins.js:125,378,391`
  - `scenario-copilot/server/services/scenario.js:268,1107,1110`
  - `witops-core/server/services/auth.js`（将删除）
- `ctx.userConfig`：当前没有插件调用；本任务删除该能力。
- 只有 `witops-core` 读 `ctx.mode`；其他插件不读。
- 本机 store 必须全局；加 `user:<id>:` 前缀会让 6 个插件现有数据读不到。

### 8.1 standalone 残留核查（2026-12-07）

搜索命令：

```bash
rg -n -i "standalone|ctx\.mode|teamMode|mode === 'team'|mode !== 'team'|mode\s*=\s*['\"]team|mode:\s*['\"]team" \
  plugins packages/server/plugins packages/server/test/plugin-*.test.js \
  packages/desktop/plugin-host packages/server/plugin-ui packages/test-support/fixtures/plugins
```

结论：

- `plugins/a2a-intake`、`plugins/accounts-core`、`plugins/acp-dispatch`、`plugins/jenkins-ops`、`plugins/scenario-copilot`、`plugins/witops-workbench`：无 `standalone`、`ctx.mode`、`teamMode`、`mode:'team'`。
  - 保留的 `mode` 是域内语义：`plugins/witops-workbench/server/routes/index.js:167,201` 与 `server/services/workbench.js:998` 的大纲保存 `mode:'save'|'replace'`；`plugins/witops-core/server/services/create-workitems.js` 的 requirement `mode:'project'|'product'`。这些不是插件运行模式。
- `plugins/README.md:3` 仍有“standalone 模式已降级”叙述，本任务更新。
- `packages/server/plugin-ui`、`packages/test-support/fixtures/plugins` 无 standalone/ctx.mode。
- `packages/server/plugins` 仍有 supervisor/sdk/version 的 mode/standalone，属本任务 R1；`packages/server/team/plugins` 的 standalone 注释随宿主删除。
- `packages/server/test/plugin-supervisor.test.js:206` 仍有 `harness.supervisor.mode = 'team'`，R7 删除；`plugin-version.test.js` 的无效 target 用 `['mobile']`，不引入 `standalone` 字符串。
- `packages/test-support/artifacts/plugin-ui.md` 是历史测试产物（含 standalone 环境描述），不是代码，不纳入代码验收；如需避免误导可标注历史。
- `packages/web/src/lib/team-normalize.js`、`packages/web/src/api/admin/*` 的 `mode:'standalone'` 是 board 运行模式，不是插件运行模式，本任务不改。
- `witops-core` 额外残留：`server/routes/index.js:275` 注释“team 下 ctx.store 已按用户分区”、`:552` `authMode: session.mode`、`server/services/core.js:1129` `authMode: session.mode`、`panel/app.css:92` 注释“standalone 面板”；一并清理。
- `.trellis/spec/backend/plugin-runtime.md` 仍描述 standalone/Team 插件宿主，本任务同步为 client 本机宿主。

## 9. 面板与 Agent API

- 工作台 `panel/index.html` 是唯一需要的 panel；团队总览 `panel/team.html` 删除。
- `plugin.json` 只保留 `witops-core` `/panel`；不再有 `/panel/team`。
- Agent API：
  - 本机 host 暴露 `/s/<secret>/witops-core/agent/*`；`plugin-agent-api.json` 含 URL + host 随机 Bearer token。
  - `witops-workitem` skill 的 `scripts/witops-agent.mjs` 读取并调用 `/agent/status|requirement|catalog/*|preview|create|operation|link`。
  - 插件用 `session.ensureToken()` 取 WitOps 平台 token（面板登录获得）。
  - Agent API token 与 WitOps token 是两回事；Agent 不接触 WitOps 密码。
  - 未登录时 `agentApi.status` 提示「请先在 Board 的 WitOps 面板登录」；`create` 返回 `CREDENTIALS_MISSING`。
  - 本机 host 有在线 session 时 `/agent/*` 注入 actorRef/credential；否则 anonymous。

## 10. 两个已修复问题

- `plugins/witops-core/panel/dialogs/link.js:234`：change 时先写 `ui.repositoryId = select.value`，再 `void load()`；避免 `load()` 内 `projectSelect()` 用旧 `ui.repositoryId` 重建下拉框并重置选择。
- `plugins/witops-core/panel/app.css:297`：`td.ops { vertical-align: middle; }`；`td.ops .tb-btn` margin 改为 `0 4px 0 0`。
- 回归测试：`plugins/witops-core/test/panel-link.test.js` 新增“切换项目后按新项目重新加载任务”；`yarn test --scope=plugins --file=witops-core` 125 passed / 0 failed。
- ego 实测：浏览器客户端工作台面板切换 Repo B 后 select 保持 `repo-b`，请求带 `repositoryId=repo-b`；52px 模拟行 `verticalAlign: "middle"`、`buttonCenterOffset: 0.25`。

## 11. 最终设计结论

- 插件核心删除现有 `mode`、`userConfigProvider`；不引入 `multiUser`/`storeActorContext`/`secretsEnabled`/`reloadable`/`agentSkillsEnabled`；只保留 `actorContext`/`localActor`/`sessionResolver`。
- store 全局；secrets 始终可用；热重载/Agent skill 始终允许；`ctx.userConfig` 删除。
- 删除 Team 插件宿主；`actors.js`/`session.js` 迁到 `packages/server/plugins/`；`team/http.js` 保留禁用空响应。
- 本机 host 补 local actor/session、`/session`、`/app/*`/`/session/open`/`/agent/*` actorRef。
- `witops-core`：
  - `createHostSession` 唯一会话；删除 `auth.js`。
  - 只保留工作台 `/panel`；删除 `team.html`/`views/team.js`/team 路由/`team-routes.test.js`；`team-view.js` 的共享 normalizer 迁到 `task-normalize.js` 后再删除。
  - 删除 `/login`、`/logout`、插件 `/session`；保留 `/session/open`、`/auth`。
  - 工作台改宿主 `/session`；保留“记住密码”作为可选；token 持久化到本机 host 的 `local-sessions.json`，密码仅在勾选时存宿主 secrets；保留两个修复。
- Agent API 保留；面板登录后可用；未登录提示面板登录。
- 旧 standalone `session` 键废弃，不迁移；用户重新登录。
- role 相关文件（`role.ts`、`plugin-transport.ts`、桌面注入）无改动。

## 12. 已确认决策

1. 只做 client 插件；Team 插件宿主删除。
2. witops-core 只保留个人工作台一个 panel；team 面板/team 路由删除。
3. 本机 store 全局，不按用户分区。
4. Agent API 保留，要求面板登录；token 持久化到本机 host，可选“记住密码”用于 token 过期后自动重登；Agent API 不主动触发登录。
