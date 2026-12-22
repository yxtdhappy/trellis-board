# 实施报告：插件会话总线

## 提交

- `12a47e9a feat(plugins): share third-party session across plugin hosts`

## 变更清单

| 文件 | 变更 |
| --- | --- |
| `packages/server/plugins/session-store.js` | 会话键改为 `userId + system + account`；新增 `sharedDir` 共享模式（每会话一个 0600 文件，tmp+rename，目录 mtime 触发重扫）；`importLegacy()` 迁移旧 `local-sessions.json`；`patch/invalidate/listOnline/mode` 等 API；旧单文件模式保持兼容 |
| `packages/desktop/plugin-host/host.mjs` | 共享目录默认 `~/.config/trellis-board/plugin-sessions`（`TRELLIS_SHARED_SESSIONS_DIR` 覆盖、`=0` 回退）；`systemIdOf()` 依次读 user-plugins / plugins / app-dir 的 `plugin.json`；转发层 `sessionClaimOf()` 检测 401/403 + `detail.reason=connection-lost` 并 `publish('session/invalidated')`；`noteSessionRenewed()` 广播 `session/renewed`；重连与失效覆盖面板路由和 `/internal/plugins/.../request` 两条入口 |
| `packages/desktop/plugin-host/local-session.mjs` | `GET /session` 返回真实 `online/invalidReason/renewCooldownMs`；`POST {auto:true}` 单次重连（先写 `renewAttemptAt`、失败保留原因、冷却 5 分钟）；`DELETE` 写 `loggedOutAt`；手动登录清 `loggedOutAt`；导出 `invalidate/renew/snapshot` |
| `packages/server/plugins/core-capabilities.js`、`supervisor.js` | 新增核心能力 `sessions.status` / `sessions.invalidate`（只返回状态，无 token）；supervisor 透传 `sessionStore` |
| `plugins/witops-core/server/services/host-auth.js` | 失效文案改为「可用统一账号重连」（reason 仍为 `connection-lost`） |
| `plugins/witops-core/panel/{index.html,core/helpers.js,core/events.js}` | 新增 `#reconnect` 按钮；`renderAuth()` 区分 connection-lost / logged-out / missing-credentials，冷却期禁用并显示剩余分钟；`reconnect` 动作走 `POST /session {auto:true}` |
| `plugins/{witops-core,accounts-core}/plugin.json` | 声明 `systemId`（`witops` / `accounts`） |
| `packages/server/test/plugin-session-store-shared.test.js` | 新增 6 项共享存储测试（跨实例可见、失效传播、logged-out、账号占用、迁移、0600 权限） |
| `packages/desktop/test/local-session.test.js` | 新增 3 项（失效如实上报 + 重连 + 冷却、logged-out 拒绝重连、重连失败保留原因），并更新退出语义 |
| `plugins/witops-core/test/{index,detail-routes}.test.js` | 断言接受新文案 |
| `.trellis/spec/backend/plugin-runtime.md` | 新增 §8.2 会话契约 |
| `plugins/witops-core/README.md` | 登录/重连说明 |

## 与已批准 PRD 的偏差

1. capability 名 `accounts.session` → 宿主核心 `sessions`：插件与宿主是两个进程，宿主是共享 store 的唯一写入方，能力放宿主不依赖 accounts-core 是否运行。PRD/design 已同步修订。
2. 失效时**保留**死 token 而非清空：插件继续用该 token 请求平台，才能稳定返回 `connection-lost`，面板据此区分「被吊销」和「未配置凭据」。显式退出（`loggedOutAt`）仍清空 token。

## 关键决策

- 每会话一个文件而不是单表：两个宿主进程 + 插件进程并发写，单表需跨进程锁；文件 + 原子 rename 无锁且可增量读。
- 用目录 mtime 判断重扫：跨进程写入立即生效，同时避免每个请求全量扫描。
- 重连必须用户显式点击：WitOps 单会话，自动重连会结束用户在网页的会话。

## 已知限制

- `sessions` 能力在未注入 store 的宿主（team 服务端）返回 `supported:false`。
- 共享目录权限依赖宿主账号；Windows 下 ACL 加固未单独验证（沿用 secrets 加固思路）。
