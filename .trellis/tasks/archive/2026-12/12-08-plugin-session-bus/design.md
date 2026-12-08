# 技术设计：插件会话总线

## 现状边界

| 层 | 现状 | 位置 |
| --- | --- | --- |
| 凭据 | accounts-core 通过 `accounts.credentials` 下发账号密码 | `plugins/accounts-core/server/routes/credentials.js`、`plugins/witops-core/server/services/core.js:97` |
| 会话存储 | 宿主按 `userId + pluginId` 存一份，文件在每实例 data-dir | `packages/server/plugins/session-store.js`、`packages/desktop/plugin-host/local-session.mjs` |
| 会话建立 | 面板 `POST /session`（手输密码）或 `GET /session` 无会话时 `/session/auto` | `local-session.mjs` `open()/auto()` |
| 失效处理 | 插件抛 `expired()`，只变文案；宿主不感知 | `plugins/witops-core/server/services/host-auth.js` |
| 事件通道 | `/events` SSE + `supervisor.publish(name,payload,{source,isPublic})` | `packages/desktop/plugin-host/host.mjs:769`、`packages/server/plugins/supervisor.js:1578` |

资源粒度（每账号每系统唯一 token）与存储粒度（每插件每实例）不一致，是本任务要消除的错配。

## 目标模型

```
           ┌──────────────────────────────┐
面板/插件 ──│ 宿主转发层 host.mjs           │── 插件业务路由（禁止各自持有 token）
           │  ├─ forwardPanel → 401 检测   │
           │  ├─ publish session/* 事件    │
           │  └─ local-session 适配层      │
           └──────────┬───────────────────┘
                      │ 读写
           ┌──────────▼───────────────────┐
           │ 共享会话存储（每记录一个文件）  │  ~/.config/trellis-board/plugin-sessions/
           │  key=userId|systemId|account  │  <sha256(key)>.json (0600)
           └──────────▲───────────────────┘
                      │ 只读/失效上报
           ┌──────────┴───────────────────┐
           │ 宿主核心能力: sessions          │  status / invalidate
           └──────────────────────────────┘
```

## D1 存储：每记录一个文件

不用单个 `sessions.json`：两个宿主进程 + 插件进程会并发写，整表读改写需要跨进程锁。
改为**一条记录一个文件**，路径 `<sharedDir>/<sha256(userId|systemId|account)>.json`：

```json
{
  "version": 1,
  "userId": "kanyifei",
  "systemId": "witops",
  "account": "Z0328",
  "token": "…",
  "witopsUserId": 283,
  "createdAt": "...", "lastSeenAt": "...", "expiresAt": "...",
  "invalidAt": null, "invalidReason": null,
  "loggedOutAt": null,
  "renewAttemptAt": null
}
```

- 原子写：写 `<file>.tmp` → `fs.renameSync`（同目录，POSIX/Windows 均原子）。
- 读：直接读文件；`ENOENT` = absent。损坏 JSON → 移到 `.corrupt-<ts>` 并当 absent（不阻塞登录）。
- 目录与文件 0600（Windows 走 ACL，沿用 `secrets.js` 的 `hardenFile` 思路）。
- 旧数据迁移：宿主启动时若共享目录为空且存在旧 `local-sessions.json` 条目，
  按 `systemId = plugin 清单声明的 systemId`（`witops-core → witops`）写入共享记录，旧文件保留不删。

`packages/server/plugins/session-store.js` 扩展点（保持现有 `createSessionStore` 兼容签名）：

- 新增 `openSharedStore({ dir, now, fs })`：`get(key) / put(record) / patch(key, fields) / remove(key) / list()`；
- 原 `createSessionStore` 的 `pluginId` 索引保留为兼容层（`pluginId → systemId` 映射来自插件清单），
  上层 `local-session` 改用 `systemId + account` 键；
- 现有 `maskAccount()` 复用于事件与日志。

## D2 宿主：失效检测、状态真实性与事件

`host.mjs` 的 `forwardPanel()` 结果在 `writePluginResult()` 前加一层判定：

```js
const claim = detectSessionClaim(result) // status 401/403 && body.detail?.reason === 'connection-lost'
if (claim) {
  localSession.invalidate({ pluginId, reason: claim.reason })
  publishSession('session/invalidated', { systemId, account: maskAccount(account), reason })
}
```

- `publishSession` 走 `runtime.supervisor.publish('session/invalidated', payload, { source: 'core' })`，
  core 默认 `isPublic: true`；`session/renewed` 同理。
- `GET /session`（`local-session.handle`）改为读取共享记录并返回：
  `{ online, account, expiresAt, source, remember, rememberSupported, invalidReason, renewCooldownMs }`；
  记录 `invalidAt` 非空或 `loggedOutAt` 非空 → `online:false`。
- token 只经 `forwardHttp` 注入 `credential`，事件与 `/session` 载荷都不含 token。

## D3 续期：单次 + 冷却 + 显式退出

`POST /session {auto:true}`（宿主内部路由，面板可达；插件 `/session/auto` 仍对面板 404）：

1. 读记录：`loggedOutAt` 非空 → `409 logged-out`（提示手动登录）；
2. `now - renewAttemptAt < 5min` → `429 cooldown`（不触碰平台）；
3. 否则写 `renewAttemptAt = now`，调用 `auto()`（`/session/auto` → accounts 凭据换 token）；
4. 成功：覆盖 token、清 `invalidAt/invalidReason`、`publish session/renewed`；
   失败：保持 invalid，返回插件原始错误（含 `auth-failed` / `missing-credentials`）。

`DELETE /session`（显式退出）：写 `loggedOutAt`，删除 token；`GET /session` 不再自动登录，
`auto:true` 返回 `logged-out`。手动 `POST /session {account,password}` 成功时清 `loggedOutAt`。

## D4 capability `sessions`（宿主核心能力）

实现落在 `packages/server/plugins/core-capabilities.js`（宿主进程持有共享 store，避免插件进程另开一份索引），
而非原计划的 accounts-core：插件进程与宿主是两个进程，宿主是会话的唯一写入方，能力放宿主更简单且不依赖
accounts-core 是否运行。capability 名定为 `sessions`（不再是 `accounts.session`）。

| method | 入参 | 返回 | 权限 |
| --- | --- | --- | --- |
| `status` | `{ systemId, account? }` | `{ state, accountMasked, expiresAt, invalidReason, updatedAt }` | `capabilities:call` |
| `invalidate` | `{ systemId, account, reason }` | `{ ok }` | `capabilities:call` + `capabilities:invoke` |

- 直接复用宿主注入的 `sessionStore`（同一共享目录），插件侧不缓存。
- 不提供 `getToken`/`renew`：续期需要平台协议，归 `witops-core` + 宿主，capability 只做状态面。
- `userId` 缺省取当前调用者；`system` 必填。
- `sessions` 作为核心能力随宿主版本发布，不需要插件 manifest 变更（`apiVersion` 不变）。

## D5 面板

`plugins/witops-core/panel/core/helpers.js` 的 `renderAuth()`：

- `online:false` 且 `invalidReason === 'connection-lost'`：显示「连接已断开，可用统一账号重连」+
  主按钮「用统一账号重连」（`bridge.post('/session', { auto: true })`）+ 次按钮「暂不重连」；
- `missing-credentials`：显示「统一账号未配置 WitOps 账号密码」+ 跳转 accounts-core 面板提示；
- 保留手动账号密码登录与「记住密码」分支（不删除现有能力）；
- `core/events.js` 增加 `reconnect` 动作与 `session/invalidated`、`session/renewed` 事件订阅
  （`bridge.onEvent`），收到 invalidated 立即 `renderAuth()`。

## 兼容与兼容矩阵

| 场景 | 行为 |
| --- | --- |
| 两宿主都用共享存储 | 单一会话，互不吊销（目标态） |
| 共享存储目录为空 + 旧 `local-sessions.json` | 一次性导入，旧文件只读保留 |
| `--shared-sessions-dir ""` / `TRELLIS_SHARED_SESSIONS=0` | 回退旧行为（每实例一份），用于回滚 |
| 插件未声明 `systemId` | 视为 `pluginId`，自动登录/手输密码路径不变 |
| 宿主未注入 store（如 team 服务端） | `sessions` 返回 `supported:false`；宿主只依赖 `auto()` 的现有失败分支 |

## 风险与权衡

| 风险 | 权衡/缓解 |
| --- | --- |
| 一键重连仍会踢掉用户在 WitOps 网页的会话 | 单会话平台无解；用「用户显式点击」+「暂不重连」把决定权交回用户，且冷却 5min 防止连点 |
| 两个实例同时 `auto` 竞态 | `renewAttemptAt` 先写后调平台；失败也算一次尝试，避免双方打平台 |
| 共享目录权限/Windows ACL | 复用 `secrets.js` 的加固逻辑；文件不存在时按 0600 创建；失败只告警不阻断 |
| 事件订阅丢事件（SSE 断线） | `/session` 快照本身是权威状态；事件只是加速刷新 |
| 旧会话导入把已失效 token 带进来 | 导入后第一次 `/mine` 会命中 401，走 invalid 流程，不额外处理 |

## 兼容性结论

- 插件业务路由不改；`/session` 只加字段，不加 breaking 变更；
- 桌面端（Tauri）沿用同一 `local-session` 适配层，Tauri 侧 `scope_dir` 不参与本任务；
- 远端 Team 服务端插件宿主不涉及（服务端插件默认关闭）。
