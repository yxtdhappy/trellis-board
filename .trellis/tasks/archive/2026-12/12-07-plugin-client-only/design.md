# 设计：插件 client-only、删除 Team 宿主、witops-core 个人工作台

## 1. 目标架构

```
role = client / server        （保持不变，只决定页面/宿主/传输）
        │
        └─ client：本机 plugin-host（唯一插件宿主）
              actorContext + localActor + sessionStore
              secrets + 全局 store + 热重载 + Agent skill
                        │
                        ▼
              PluginSupervisor（无 mode、无 team 能力开关）
                        │  initialize：不再下发 mode
                        ▼
              插件进程（同一套代码，不读 role/mode）
                ctx.currentActor / currentCredential / store / secrets
```

- 插件只在 client 本机 host 运行；Team 插件宿主删除。
- `role` 仍是 `server|client`，但本任务不改 role 解析/传输；插件代码不读 role。
- `witops-core` 是个人工作台：一个 panel `/panel`，查看自己的 WitOps 任务、关联 Trellis、派发；没有 team 视角。
- Agent API 保留：本机 host 的面板登录 session 提供 WitOps 平台 token；Agent 通过 host token 调用 `/agent/*`。

## 2. 关键决策

### 2.1 插件核心只保留 client 能力

**选择**：删除现有 `mode`、`userConfigProvider`；不引入 `multiUser`、`storeActorContext`、`secretsEnabled`、`reloadable`、`agentSkillsEnabled` 这些双模式开关；只保留 `actorContext`、`localActor`、`sessionResolver`。

**原因**：
- Team 插件宿主删除后，没有第二个宿主需要这些开关；保留它们只会留下“team 概念”的残影。
- client-only 下 store 必须全局、secrets 必须可用、热重载/Agent skill 必须允许；用开关表达反而是死配置。
- `actorContext`/`localActor`/`sessionResolver` 是 client 宿主真实需要的：身份、credential、session。

**边界**：
- `requireActor` 有 actorRef 就解析，否则回退 `localActor`；不再因为“缺少 actor”直接 401。
- `forwardHttp` 有 actorRef 就注入 actor/credential；没有就不注入，由本机 host 决定哪些路径签发。
- store 不再有 `storeScope`，所有插件共用全局命名空间。
- `ctx.userConfig` 删除；当前没有插件使用。

### 2.2 删除 Team 插件宿主，迁出通用 actor/session

**选择**：
- `packages/server/team/plugins/actors.js` → `packages/server/plugins/actor-context.js`。
- `packages/server/team/plugins/session.js` → `packages/server/plugins/session-store.js`（含 `maskAccount`）。
- 删除 `host.js`、`http.js`、`policy.js`、`settings.js`、`bindings.js`、`registry.js` 及 Team 插件测试。
- `packages/server/team/http.js` 保留“插件机制关闭”的空响应。

**原因**：
- 本机 host 需要 actor/session；这两个模块本身是通用的（`db` 可选），只是之前放在 team 目录。
- 其余 Team 插件宿主模块依赖 team 的 policy/settings/bindings/registry，client 不需要。
- 直接删除会让 `/api/plugins`、`/api/panels` 404，Web 管理页会报错；保留空响应更平滑，后续重做服务端插件能力时再替换。

**迁移细节**：
- `actors.js` 的 `teamError`/team `ERROR_CODES` 改为 `packages/server/plugins/protocol.js` 的 `appError`/`ERROR_CODES`；错误文案去掉“team 模式”。
- `session.js` 的 `teamError` 改为 `appError`；`INVALID_INPUT` → `INVALID_ARGUMENT`，`ACCOUNT_IN_USE` → `PERMISSION_DENIED`（本机单用户不会触发冲突）。
- 两个模块的 `db` 参数保留可选；本机传 `null`。
- `team-plugin-actors.test.js`/`team-plugin-session.test.js` 迁为 `plugin-actor-context.test.js`/`plugin-session-store.test.js`，调整导入和错误码断言。

### 2.3 本机 store 保持全局

**选择**：删除 `storeScope`，store key 不加前缀。

**原因**：
- 本机还承载 6 个使用 `ctx.store` 的插件；加 `user:<id>:` 前缀会让现有数据读不到。
- 本机是单用户，全局 store 不产生跨用户泄漏。
- Team 宿主删除后，没有第二个 store 语义需要兼容。

### 2.4 witops-core 只保留个人工作台

**选择**：
- 删除 `panel/team.html`、`panel/views/team.js`、`test/team-routes.test.js`。
- `server/services/team-view.js` 不能整体直接删除：`normalizeTeamTasks` 仍被工作台 `/item-detail` 与 `loadGroupStoryIndex` 使用。
  - 共享 normalizer（`rowsOf`、`kindOf`、`normalizeTeamTask`、`normalizeTeamTasks` 及内部 helper）迁到 `server/services/task-normalize.js`，重命名 `normalizeTeamTask`→`normalizeTask`、`normalizeTeamTasks`→`normalizeTasks`。
  - 删除 team 专用 `groupByRequirement`、`buildTaskFilters`、`sanitizePreferences`、`sortRequirements`、`sortChildren`、`ORPHAN_GROUP_KEY`；随后删除 `team-view.js`。
  - `test/team-view.test.js` 拆分：normalizer 用例迁 `test/task-normalize.test.js`；team 专用用例删除。
- 删除 team 专用路由 `/project-space`、`/project-tasks`、`/children`、`/users`、`/iterations`。
- 保留工作台 `/panel` 与工作台路由。
- `team-auth.js` → `host-auth.js`，`createTeamSession` → `createHostSession`。

**原因**：
- 用户明确：`witops-core` 是 client 中个人使用的工具，查看个人 WitOps 任务并完成 Trellis 闭环；不需要 team 视角 panel。
- 工作台已经覆盖个人任务、关联 Trellis、操作列、派发；团队总览是另一套只读多项目视图，删除后不影响个人闭环。
- 删除 team 路由/视图后，插件只剩一套实现，不再有 `teamMode` 分支。

### 2.5 Agent API 保留，要求面板登录

**选择**：保留 `/agent/*`、`plugin-agent-api.json`、`witops-workitem` skill；本机 host 有在线 session 时注入 actorRef/credential；未登录返回 `CREDENTIALS_MISSING`/面板登录提示；Agent API 不主动触发登录。

**原因**：
- Agent API 用于让编码 Agent 创建 WitOps 任务/Bug 并回写 Trellis taskKey，是 Trellis 闭环的一部分。
- 现有 `witops-workitem` skill 已明确“认证缺失时让用户打开 WitOps 面板登录”，面板登录是既有 UX。
- 面板侧自动重登需要保存账号密码；仅用户勾选“记住密码”时由宿主 secrets 保存，Agent API 不主动触发登录。

### 2.6 Rust/Tauri 不改

- 本次不改 `packages/desktop/src-tauri/`：role 注入、插件宿主拉起参数、Tauri 命令、面板 URL 重写、CSP 都保持现状。
- `plugin_host.rs` 已把 `userId`/`username`/`serverUrl` 通过 `--user-json` 传给 host；localActor 直接使用，`displayName` 可回退到 `username`。
- `desktop_plugin_request` 是通用转发，host 新增的 `/session` 也走同一条路径；无需新增 Tauri 命令。
- 只做回归验证：`cargo check --manifest-path packages/desktop/src-tauri/Cargo.toml`；若改动触及 host 参数，再跑 `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml plugin_host`。

## 3. PluginSupervisor 改动

文件：`packages/server/plugins/supervisor.js`

### 3.1 构造参数

```js
constructor({
  ...,
  actorContext = null,
  localActor = null,
  sessionResolver = null,
}) {
  ...
  this.actorContext = actorContext
  this.localActor = localActor
  this.sessionResolver = sessionResolver
}
```

删除 `mode`、`this.mode`、`userConfigProvider`；不新增 `multiUser`、`storeActorContext`、`secretsEnabled`、`reloadable`、`agentSkillsEnabled`。

### 3.2 initialize

删除 `mode: this.mode`；SDK 同步删除 `ctx.mode`。

### 3.3 requireActor

```js
requireActor(state, params) {
  if (!this.actorContext) return null
  const ref = params?.actorRef
  if (ref) {
    return this.actorContext.resolve({ ref, pluginId: state.id })
  }
  return this.localActor
}
```

- 本机 host 对 `/app/*`、`/session/open`、`/internal/*/request` 主动签发 actorRef；`/panel/*` anonymous。
- 无 actorRef 的 `run/start` 使用 localActor；没有 localActor 时返回 null。

### 3.4 forwardHttp

```js
if (this.actorContext && actorRef) {
  payload.actorRef = actorRef
  const actor = this.actorContext.resolve({ ref: actorRef, pluginId: state.id })
  payload.actor = actor
  const credential = this.sessionResolver?.(actor.userId, state.id) ?? null
  payload.credential = credential
    ? {
        token: credential.token,
        account: credential.account ?? null,
        expiresAt: new Date(credential.expiresAt).toISOString(),
      }
    : null
}
```

- 删除 `multiUser` 的 401 分支（当前代码没有该分支，保持不引入）。
- 没有 actorRef 时不注入；插件调用 `ctx.currentActor()` 得到 null，调用 `ctx.currentCredential()` 得到 null。

### 3.5 删除其他 mode 分支

| 位置 | 处理 |
| --- | --- |
| `reloadConfig` | 删除 `if (this.mode === 'team')` 拒绝；始终允许 |
| `agent-skills/reconcile` | 删除 `if (this.mode === 'team')` 拒绝；始终允许 |
| `run/start` | `const actor = this.requireActor(state, params)` |
| `userConfig/get` | 删除方法；SDK 删除 `ctx.userConfig` |
| `secrets/get|set|delete` | 删除 `if (this.mode === 'team')` 拒绝；始终走 secretsStore/file |
| `storeScope` | 删除；store 调用直接使用原 key |

## 4. SDK / runtime / version

### 4.1 `packages/server/plugins/sdk.js`

- 删除 `ctx.mode` 默认值与 `handleInitialize` 赋值。
- 删除 `ctx.userConfig` 暴露。
- 注释“team 模式下每次插件调用都要带当前是谁”改为“本机宿主下每次插件调用可带当前是谁”。
- `actorRefOf()` 逻辑不变。

### 4.2 `packages/server/plugins/runtime.js`

`createPluginRuntime` 只新增/透传 `actorContext`、`localActor`、`sessionResolver`；删除 mode 及其他开关。

### 4.3 `packages/server/plugins/version.js`

```js
const allowed = ['desktop']
```

- 现有插件清单都是 `desktop`（`witops-workbench` 未写 targets，默认通过）。
- 测试：`targets:['server']`、`targets:['mobile']` 应被判 invalid-manifest；不再使用 `standalone` 字符串。

## 5. 删除 Team 插件宿主

### 5.1 迁移 actor/session

新文件：

- `packages/server/plugins/actor-context.js`：从 `packages/server/team/plugins/actors.js` 迁移。
  - 保留 `createActorContext({db, ttlMs, maxEntries, now})`、`issue`、`resolve`、`sweep`、`stop`、`size`。
  - `issue` 缺 actor/pluginId → `appError(ERROR_CODES.PERMISSION_DENIED/INVALID_ARGUMENT, ...)`。
  - `resolve` 使用 `appError(ERROR_CODES.PERMISSION_DENIED, ...)`；文案去掉“team 模式”。
- `packages/server/plugins/session-store.js`：从 `packages/server/team/plugins/session.js` 迁移。
  - 保留 `DEFAULT_SESSION_TTL_MS`、`DEFAULT_MAX_SESSIONS`、`maskAccount`、`createSessionStore`。
  - 错误改为 `appError`；`INVALID_INPUT` → `INVALID_ARGUMENT`，`ACCOUNT_IN_USE` → `PERMISSION_DENIED`。
  - `db` 可选；本机 `null`。
  - 增加可选 `persistFile`：本机 host 传 `dataDir/local-sessions.json`；启动时 load、create/revoke/sweep 后 save；只存 `userId`/`pluginId`/`token`/`account`/`expiresAt`，文件 0600；不存密码。

删除：

- `packages/server/team/plugins/host.js`
- `packages/server/team/plugins/http.js`
- `packages/server/team/plugins/policy.js`
- `packages/server/team/plugins/settings.js`
- `packages/server/team/plugins/bindings.js`
- `packages/server/team/plugins/registry.js`
- `packages/server/team/plugins/actors.js`（迁移后）
- `packages/server/team/plugins/session.js`（迁移后）
- `packages/server/test/team-plugin-host.test.js`
- `packages/server/test/team-plugin-http.test.js`
- `packages/server/test/team-plugin-policy.test.js`
- `packages/server/test/team-plugin-registry.test.js`
- `packages/server/test/team-plugin-settings.test.js`
- `packages/server/test/team-plugin-gating.test.js`
- `packages/server/test/team-plugin-actors.test.js`（迁为 plugin-actor-context）
- `packages/server/test/team-plugin-session.test.js`（迁为 plugin-session-store）
- `packages/server/test/team-client-updates.test.js:24` 的 `pluginAllowlist: []` 字段删除。

### 5.2 `packages/server/team/http.js`

- 删除 import：
  ```js
  import { createTeamPluginHost } from './plugins/host.js'
  import { createDisabledTeamPluginRoutes, createTeamPluginRoutes } from './plugins/http.js'
  ```
- 删除 `teamPluginsEnabled` import（`http/context.js` 仍保留 `features.pluginsEnabled:false`）。
- 删除 `pluginRoutes` 参数、`pluginsEnabled`、`pluginHost`、`pluginRoutes`、`pluginHost.start()`、`TRELLIS_TEAM_PLUGINS_ALLOWLIST` 日志。
- 在请求分发处保留空响应：
  ```js
  if (request.method === 'GET' && url.pathname === '/api/panels') {
    sendJson(response, 200, { panels: [] })
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/plugins') {
    sendJson(response, 200, { disabled: true, plugins: [] })
    return
  }
  if (url.pathname.startsWith('/api/plugins/') || url.pathname.startsWith('/api/plugin-events')) {
    throw teamError(404, ERROR_CODES.PLUGIN_DISABLED, '插件机制已关闭')
  }
  ```
  具体插入点按现有 `:193-220` 的插件分支替换；确保 `sendJson`/`teamError` 在作用域内。
- 删除 `config.pluginAllowlist` 读取。

### 5.3 `packages/server/config.js`

- 删除 `pluginAllowlist: parsePluginAllowlist(env.TRELLIS_TEAM_PLUGINS_ALLOWLIST)`。
- 删除 `parsePluginAllowlist`（若无其他引用）。
- 更新相关配置测试（若有）。

### 5.4 Web 管理页

- `packages/web/src/api/team-plugins.ts`、`features/admin/PluginsTab.tsx`、`ProjectsTab.tsx` 本次不重做。
- `/api/plugins` 返回 `{disabled:true, plugins:[]}`，`listTeamPlugins` 返回空数组；页面显示空/禁用。
- `/api/plugins/<id>/*` 返回 404；管理页没有数据时不会触发这些操作。

## 6. 本机 host：client 全能力

文件：`packages/desktop/plugin-host/host.mjs`；新增 `packages/desktop/plugin-host/local-context.mjs`、`local-session.mjs`。

### 6.1 本地 actor/session

```js
import { createActorContext } from '@trellis-board/server/plugins/actor-context.js'
import { createSessionStore, maskAccount } from '@trellis-board/server/plugins/session-store.js'

const localUserId = String(parsedUserInfo?.id ?? parsedUserInfo?.userId ?? 'local')
const localActor = {
  userId: localUserId,
  user: { displayName: parsedUserInfo?.name ?? parsedUserInfo?.displayName ?? parsedUserInfo?.username ?? '本机用户' },
  systemAdmin: true,
  teams: [],
  projects: [],
  activeTeamId: null,
}
const localActors = createActorContext({ db: null })
const localSessions = createSessionStore({
  db: null,
  persistFile: path.join(dataDir, 'local-sessions.json'),
})

const runtime = createPluginRuntime({
  ...,
  actorContext: localActors,
  localActor,
  sessionResolver: (userId, pluginId) => localSessions.entryOf(userId, pluginId),
})
```

- `localActors.issue({ actor: localActor, pluginId })` 每次请求签发 60s actorRef。
- `shutdown()` 调 `localActors.stop()` / `localSessions.stop()`。

### 6.2 `/session`

`local-session.mjs` 暴露 `handleLocalSession({ pluginId, method, body, base, forwardPanel, context })`：

```js
if (method === 'GET') {
  let entry = context.sessions.statusOf(context.userId, pluginId)
  if (!entry) entry = await context.restoreRemembered(pluginId)
  return {
    status: 200,
    body: {
      online: Boolean(entry),
      account: entry ? maskAccount(entry.account) : null,
      expiresAt: entry?.expiresAt ?? null,
      source: entry ? 'host' : null,
      remember: context.hasRemembered(pluginId),
      rememberSupported: context.rememberSupported,
    },
  }
}
if (method === 'DELETE') {
  context.sessions.revokeUser(context.userId, pluginId, { reason: 'logout' })
  await context.clearRemembered(pluginId)
  return { status: 200, body: { online: false } }
}
if (method !== 'POST') return { status: 405, body: { error: 'method not allowed' } }
const payload = JSON.parse(body || '{}')
const account = String(payload.account ?? '').trim()
const password = String(payload.password ?? '')
const remember = payload.remember === true
if (!account || !password) return { status: 400, body: { error: '请填写 WitOps 账号和密码' } }

const actorRef = context.actors.issue({ actor: context.actor, pluginId }).ref
const result = await forwardPanel(
  pluginId, 'session/open', '', base, 'POST',
  JSON.stringify({ account, password }),
  { 'content-type': 'application/json' },
  { actorRef, anonymous: false },
)
const data = parsePluginBody(result)
if (Number(result?.status ?? 200) >= 400 || !data?.token) return result
const entry = context.sessions.create({
  userId: context.userId,
  pluginId,
  account: data.account ?? account,
  token: data.token,
  witopsUserId: data.userId ?? null,
})
if (remember && context.rememberSupported) await context.saveRemembered(pluginId, { account, password })
else await context.clearRemembered(pluginId)
return {
  status: 200,
  body: {
    online: true,
    account: maskAccount(entry.account),
    expiresAt: new Date(entry.expiresAt).toISOString(),
    source: 'host',
    remember: remember && context.rememberSupported,
    rememberSupported: context.rememberSupported,
  },
}
```

- `/api/plugins/<id>/session` 与 `/s/<secret>/<id>/session` 复用。
- 密码只在 POST body 中出现；`remember` 为 true 时写入宿主 secrets（`host/witops-core-session`），否则删除。
- `rememberSupported = Boolean(secretsStore)`；无 secrets 的宿主禁用记住密码，token 持久化仍可用。
- `restoreRemembered`/`saveRemembered`/`clearRemembered` 由 host 提供：secrets key `host/witops-core-session` 存 JSON `{account,password}`；无 secrets 时 `rememberSupported=false`。
- `restoreRemembered` 只在 token 过期/缺失时用 secrets 中的账号密码调 `/session/open`；失败清掉 secret，返回未登录。

### 6.3 转发与 actorRef

`forwardPanel` 增加 `{ actorRef = null, anonymous = true }`，传给 `supervisor.forwardHttp`。

secret 前缀分支：

```js
if (subPath === 'session') {
  const result = await handleLocalSession(pluginId, method, body, base)
  writePluginResult(response, result, options.secret, options.panelPrefix)
  return
}
const needsActor =
  subPath === 'session/open' ||
  subPath.startsWith('app/') ||
  subPath.startsWith('agent/')
const actorRef = needsActor
  ? localActors.issue({ actor: localActor, pluginId }).ref
  : null
const result = await forwardPanel(
  pluginId, subPath, url.search, base, method, body, headers,
  { actorRef, anonymous: !needsActor },
)
```

- `/panel`、`/panel/*`：anonymous。
- `/app/*`、`/session/open`：actorRef + 非 anonymous。
- `/agent/*`：走 `handleAgentApi`；其中在 `localSessions.statusOf(localUserId, pluginId)` 有在线 entry 时补 actorRef，否则 anonymous。`handleAgentApi` 的 host token 校验不变。
- `/internal/plugins/:id/request`：actorRef + 非 anonymous；若 `path === '/session'` 或 `/session/...`，转给 host session handler，不落到插件；`/internal/plugins/:id/asset` anonymous。

### 6.4 面板清单

`runtime.panels()` 读 `plugin.json` 的 `panels[]`；`witops-core` 只有一个 `/panel`，client 只列一个面板。无需改 `plugin-transport`。

## 7. witops-core 个人工作台

### 7.1 会话

`server/services/core.js`：

```js
import { createHostSession, resolveAuthMode } from './host-auth.js'
...
const session = createHostSession({ ctx, client })

function cacheScope() {
  const userId = text(ctx.currentActor?.()?.userId)
  return userId ? `user:${userId}` : null
}
```

- 删除 `teamMode`、`createSession`。
- `registerPanelRoutes(ctx, { asset })`；`routesApi` 删除 `teamMode`。
- `authMode: session.mode` 改 `'host'`（`core.js:1129` 启动日志同改）。

`server/services/host-auth.js`（原 `team-auth.js`）：

```js
function status() {
  const current = credential()
  return {
    status: current ? 'authenticated' : 'anonymous',
    source: current ? 'host' : null,
    account: current?.account ? maskAccount(current.account) : null,
    userId: numberOrNull(current?.witopsUserId),
    expiresAt: current?.expiresAt ?? null,
    hasToken: Boolean(current),
    hasConfigPassword: false,
    hasStoredPassword: false,
    hasStoredSession: false,
    rememberEnabled: false,
  }
}
```

- 删除 `mode:'team'`；`login` 日志改 `source:'host'`。
- `ensureToken` 只读 `ctx.currentCredential()`；无宿主 session 抛“请先在面板登录”。
- `resolveAuthMode` 从 `auth.js` 迁入；`core.js:77` 继续用。

### 7.2 路由

`server/routes/index.js`：

- 删除 `teamMode` 解构与 `if (teamMode) { ... }` 包裹。
- 保留：`POST /session/open`、`GET /auth`、工作台路由。
- 删除：`/project-space`、`/project-tasks`、`/children`、`/users`、`/iterations`、插件 `/session`、`/login`、`/logout`。
- 清理 team 专用 import（`buildTaskFilters`、`groupByRequirement`、`sanitizePreferences` 等，按实际引用）。
- `authMode: session.mode` 改 `'host'`。
- `routes/index.js:275` 注释“team 下 ctx.store 已按用户分区”改为“本机宿主单用户，面板偏好落服务端 store”。

`server/routes/panel.js`：

```js
export function registerPanelRoutes(ctx, { asset }) {
  ctx.http.route('GET', '/panel', () => asset('index.html', 'text/html; charset=utf-8'))
  const assets = {
    'app.js': 'text/javascript; charset=utf-8',
    'app.css': 'text/css; charset=utf-8',
    'detail.css': 'text/css; charset=utf-8',
    'sanitize-html.js': 'text/javascript; charset=utf-8',
    'link-badge.js': 'text/javascript; charset=utf-8',
    'core/state.js': 'text/javascript; charset=utf-8',
    'core/helpers.js': 'text/javascript; charset=utf-8',
    'core/events.js': 'text/javascript; charset=utf-8',
    'views/board.js': 'text/javascript; charset=utf-8',
    'views/projects.js': 'text/javascript; charset=utf-8',
    'views/dispatch.js': 'text/javascript; charset=utf-8',
    'views/detail.js': 'text/javascript; charset=utf-8',
    'dialogs/preview.js': 'text/javascript; charset=utf-8',
    'dialogs/link.js': 'text/javascript; charset=utf-8',
  }
  for (const [name, type] of Object.entries(assets)) {
    ctx.http.route('GET', `/panel/${name}`, () => asset(name, type))
  }
}
```

- 不再有 `team.html`、`views/team.js`、`/panel/team`。

`plugin.json`：

```json
{
  "id": "witops-core",
  "version": "2.3.0",
  "panels": [
    {
      "id": "witops-core",
      "title": "WitOps 任务",
      "entry": "/panel",
      "placement": "view",
      "order": 25
    }
  ]
}
```

### 7.3 删除 team 视角

- 删除 `panel/team.html`。
- 删除 `panel/views/team.js`。
- 共享 normalizer 迁移：
  - 新建 `server/services/task-normalize.js`，从 `team-view.js` 迁入 `rowsOf`、`kindOf`、`normalizeTeamTask`、`normalizeTeamTasks` 及内部 helper；导出名改为 `normalizeTask`、`normalizeTasks`。
  - `server/services/core.js:20` 改为从 `task-normalize.js` import `normalizeTasks`；`normalizeProjectTasks` 继续委托。
  - `server/routes/index.js:4` 删除 `team-view.js` import。
- 删除 team 专用函数：`groupByRequirement`、`buildTaskFilters`、`sanitizePreferences`、`sortRequirements`、`sortChildren`、`ORPHAN_GROUP_KEY`。
- 删除 `server/services/team-view.js`。
- 删除 `test/team-routes.test.js`。
- `test/team-view.test.js` 拆分：normalizer 用例迁 `test/task-normalize.test.js`；team 专用用例删除。
- `panel/index.html` 不加载 `views/team.js`；工作台保持。
- `panel/app.css:92` 注释“standalone 面板”改为“工作台面板”。

### 7.4 工作台登录

`panel/index.html`：
- 保留“记住密码” checkbox。
- 提示改为“不勾选时密码不保存；勾选后由本机宿主加密保存，用于 token 过期后自动重登”。

`panel/core/events.js`：
```js
// 退出
await bridge.delete('/session')
state.auth = { online: false, account: null }
state.notice = '已退出登录'

// 登录
const result = await bridge.post('/session', {
  account: byId('account').value.trim(),
  password: byId('password').value,
  remember: byId('remember').checked,
})
state.auth = result
```

`panel/views/dispatch.js:11`：
```js
state.auth = await bridge.get('/session')
```

`panel/core/helpers.js:34-38`：
```js
function authLabel(auth) {
  if (!auth?.online) return '未登录'
  return auth.account ? `${auth.account} · 已登录` : '已登录'
}

function renderAuth() {
  const auth = state.auth
  const online = auth?.online === true
  byId('auth-chip').textContent = authLabel(auth)
  byId('auth-chip').dataset.state = online ? 'authenticated' : 'anonymous'
  byId('login').hidden = online
  byId('logout').hidden = !online
  const remember = byId('remember')
  if (remember) {
    remember.checked = auth?.remember === true
    remember.disabled = auth?.rememberSupported === false
  }
  if (!online) {
    byId('login-hint').textContent = '不勾选时密码不保存；勾选后由本机宿主加密保存，用于 token 过期后自动重登。'
  }
}
```

- 保留 `panel/dialogs/link.js:234` 与 `panel/app.css:297`。

### 7.5 Agent API

- `server/services/create-workitems.js` 的 `createAgentWorkitemApi` 不改协议；`statusRoute` 的 `session.status()` 现在返回 host 状态，无 mode。
- `statusRoute` 的 `hasStoredPassword`/`hasStoredSession` 来自 `host-auth`，均为 false；`hasConfiguredCredential` 仍检查 `config.credentials`，但 `ensureToken` 只读宿主 credential；无宿主 session 时 catch 并返回 `deferredError` + hint。
- `create`/`link` 的 `session.ensureToken()` 无宿主 session 时抛 `CREDENTIALS_MISSING`；本机 host 的 `/agent/*` 有在线 session 时注入 actorRef/credential。
- `witops-workitem` skill 文档保持“认证缺失时让用户打开面板登录”；不要求 Agent 输入密码。

### 7.6 其他插件与残留审计

- `plugins/a2a-intake`、`accounts-core`、`acp-dispatch`、`jenkins-ops`、`scenario-copilot`、`witops-workbench` 无 `standalone`/`ctx.mode`/`teamMode`/`mode:'team'` 运行分支；只使用 `ctx.store`/`ctx.secrets`，不改业务代码。
- 保留各插件域内 `mode`：`witops-workbench` 大纲保存 `mode:'save'|'replace'`、`witops-core` requirement `mode:'project'|'product'` 等，不是插件运行模式。
- `plugins/README.md` 删除 standalone/team 模式叙述；`.trellis/spec/backend/plugin-runtime.md` 同步为 client 本机宿主。
- `packages/server/plugin-ui`、`packages/test-support/fixtures/plugins` 无 standalone；历史产品文档、归档任务、`packages/test-support/artifacts/plugin-ui.md` 不改。
- 最终审计命令：
  ```bash
  rg -n -i "standalone|ctx\.mode|teamMode|mode === 'team'|mode !== 'team'|mode\s*=\s*['"]team|mode:\s*['\"]team" \
    packages/server/plugins packages/server/test/plugin-*.test.js packages/desktop/plugin-host \
    packages/server/plugin-ui packages/test-support/fixtures/plugins plugins
  ```
  插件代码/测试中不应再出现 `standalone`；无效 target 用 `['server']`/`['mobile']`。

## 8. 数据流

### 面板登录（client）

```
panel POST /session {account,password,remember}
  → host handleLocalSession
  → localActors.issue(localActor, pluginId)
  → supervisor.forwardHttp(/session/open, actorRef)
  → plugin host-auth.login → WitOps /login → {token, account, userId}
  → localSessions.create({userId, pluginId, token, ...})
  → if remember: secrets.set(host/witops-core-session, {account,password})
  → panel GET /session → {online:true, account, remember}
```

### host 重启

```
host start
  → sessionStore.load(local-sessions.json)
  → token 未过期：/session 直接 online，/app/* 注入 credential
  → token 过期：读取 host/witops-core-session
      → 有记住密码：调 /session/open 刷新，成功恢复
      → 无记住密码：/session online:false，面板显示登录
```

### 工作台查询

```
panel GET /project-tasks?...
  → host forwardPanel(/project-tasks, actorRef)
  → supervisor.forwardHttp injects actor + credential
  → plugin host-auth.ensureToken / authorized
  → WitOps /task/task/page
```

### Agent API

```
agent CLI (plugin-agent-api.json host token)
  → host /agent/* (verify Bearer)
  → if panel session online: issue actorRef
  → supervisor.forwardHttp(/agent/*, actorRef)
  → plugin agentApi → session.ensureToken → WitOps
```

### 未登录 Agent API

```
agent CLI → host /agent/* (host token ok)
  → no panel session → anonymous
  → plugin agentApi.status → hint “请先在 Board 的 WitOps 面板登录”
  → create/link → CREDENTIALS_MISSING
```

## 9. 测试计划

### 9.1 插件核心

`packages/server/test/plugin-supervisor.test.js`：
- 删除 `harness.supervisor.mode='team'`。
- 覆盖：
  - `actorContext` + actorRef → `payload.actor`/`payload.credential`。
  - 无 actorRef + localActor → `requireActor` 返回 localActor。
  - store key 无前缀（全局）。
  - secrets 可读写。
  - `ctx.userConfig` 不存在。
  - `run/start` 使用 localActor。
  - `reloadConfig`/agent-skills 始终允许。

`packages/server/test/plugin-actor-context.test.js`（迁自 team-plugin-actors）：
- issue/resolve/过期/pluginId 不匹配/stop。

`packages/server/test/plugin-session-store.test.js`（迁自 team-plugin-session）：
- create/status/entryOf/revoke/account conflict（单用户不触发）。
- `persistFile`：create 后写文件、重启 load、过期条目丢弃、revoke 后删除。

`packages/server/test/plugin-version.test.js`：
- `targets:['server']`、`['mobile']` 被拒；`['desktop']` 通过；不使用 `standalone` 字符串。

### 9.2 本机 host

新增 `packages/desktop/plugin-host/test/local-session.test.js`：
- GET 未登录 `{online:false}`；POST 成功存 token；GET online；DELETE 撤销。
- POST `remember:true` 写 secrets；GET token 过期时用记住密码自动重登；DELETE 清 secrets。
- host 重启后从 `local-sessions.json` 恢复 token，不要求重新登录。
- POST 缺字段 400；插件 401 透传；插件未运行 503。
- `handleLocalSession` 用 fake `forwardPanel` 注入。

新增 `packages/desktop/plugin-host/test/local-context.test.js`：
- userId 解析 `id`/`userId`/`local`；displayName；sessionResolver；stop。

转发测试（若 host 可注入 fake supervisor）：
- `/app/*` 带 actorRef；`/panel/*` anonymous；`/session/open` 带 actorRef；`/agent/*` 有 session 注入。
- `/internal/plugins/:id/request` 的 `/session` 被 host 拦截，不落到插件。

### 9.3 服务端

新增 `packages/server/test/server-plugin-disabled.test.js`：
- `GET /api/plugins` → `{disabled:true, plugins:[]}`。
- `GET /api/panels` → `{panels:[]}`。
- `GET /api/plugins/x` → 404 `PLUGIN_DISABLED`。
- 不再有 `mode` 字段。

删除 `team-plugin-*.test.js`；确认 `packages/server/test` 无 Team 插件引用。

### 9.4 witops-core

删除 `test/team-routes.test.js`；新增 `test/host-session.test.js`：
- `POST /session/open` 成功返回 token；`GET /auth` 无 mode；无宿主 credential 时 `ensureToken` 抛错。
- `/panel` 返回 index.html；`/panel/team` 404（已删除）。

`test/index.test.js`：
- `/auth` 去 mode。
- 删除 `/login`、`/logout`、插件 `/session` 用例。
- `/panel` 始终 index.html。

`test/accounts-integration.test.js`：
- `/login` 用例改 `/session/open` 或删除。

`test/panel-link.test.js`：
- 保留项目切换回归；可选加 `td.ops` CSS 断言。

### 9.5 回归命令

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

### 9.6 手工/ego 验证

- 浏览器客户端：
  - 插件列表只有“WitOps 任务”一个面板；没有团队总览。
  - 工作台：未登录显示登录；登录后加载项目/任务；关联弹窗切换项目后 select 保持、请求带新 `repositoryId`、列表更新；操作列按钮垂直居中。
  - 重启 host 后 token 自动恢复、不需要重新登录；token 过期且勾选记住密码时自动重登；退出登录后清除。
- Agent API：
  - 面板登录后，`witops-workitem` CLI `status` 返回 `ready:true`。
  - 未登录时 `status` 返回 `ready:false` + 面板登录提示；`create` 返回 `CREDENTIALS_MISSING`。
- 记录到 `{TASK_DIR}/e2e-report.md` / `api-e2e-report.md`。

## 10. 上线顺序与回滚

1. **插件核心**：删除 mode/team 开关，保留 actor/localActor/sessionResolver；补单测。
2. **Team 宿主删除 + 通用模块迁移**：迁 actor/session，删 team/plugins，改 server http/config；补 disabled 测试。
3. **本机 host**：local actor/session、`/session`、actorRef；补 host 测试。
4. **witops-core**：host-auth、删 auth/team panel/team routes、工作台 `/session`；补插件测试。
5. **Agent API**：host `/agent/*` 注入 actorRef；确认面板登录后可用。
6. **文档/回归**：README/注释、全量测试、浏览器客户端 e2e。
7. **提交/归档**：任务目录随工作提交；`task.py archive`。

- 步骤 1-3 之间浏览器客户端可能暂不可用；开发分支内完成，不单独发布。
- 回滚：按提交回滚；本机 host session 与插件 host-auth 必须一起回滚（否则插件需要 credential 而 host 不提供）。
- 无 destructive migration；旧 `session` 键保留但不再读取。

## 11. 风险

| 风险 | 缓解 |
| --- | --- |
| `/app/*` 漏传 actorRef → `CREDENTIALS_MISSING` | 集中 `needsActor` 判断；单测覆盖 |
| 本机 store 误加前缀 → 6 插件数据读不到 | 删除 `storeScope`；store 全局；测试断言 key 不变 |
| 删除 Team 宿主后 `/api/plugins` 404 导致管理页报错 | 保留 disabled 空响应；`/api/plugins/*` 404 有明确错误码 |
| 迁移 actor/session 错误码不兼容 | 统一 `appError`；本机 handler 映射 400/401/409 |
| Agent API 无面板登录时不可用 | 明确提示面板登录；skill 文档已有同样要求 |
| 删除 team 路由后遗漏工作台依赖 | 先用 `rg` 确认 team 路由只被 `views/team.js` 使用；工作台测试覆盖 |
| `host-auth` 重命名遗漏 import/test | 全仓 `rg createTeamSession|team-auth|team-view|team-routes`；测试全绿 |
| 旧 standalone session 丢失 | 明确需重新登录一次；之后 token 持久化 |

## 12. 已确认决策

- 只做 client 插件；Team 插件宿主删除。
- witops-core 只保留个人工作台一个 panel；team 面板/team 路由删除。
- 本机 store 全局，不按用户分区。
- Agent API 保留，要求面板登录；面板侧可选记住密码自动重登。
- token 持久化到本机 host 的 `local-sessions.json`；密码仅在勾选记住密码时存宿主 secrets。
- role 不变，插件代码不读 role。
