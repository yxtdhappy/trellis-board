---
mode: inline-self-check
agent: main-session
session: 12-08-plugin-session-bus
commit: "12a47e9aa1110b23e937eb922c704b9e7e818a4b"
---

# 检查报告：插件会话总线

## 验收对照

| # | 验收项 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | 同一用户 + 同一系统 + 同一账号在 4517/4516 共享一条会话 | ✅ | 两宿主 `GET /session` 返回相同 `expiresAt`（`2026-12-08T16:30:38.734Z`） |
| 2 | 一边登录不再吊销另一边 | ✅ | 在 4516 重连后，4517 与 4516 的 `/mine` 均 200 |
| 3 | 平台踢掉会话后 `/session` 如实返回 `online:false` + `invalidReason=connection-lost` | ✅ | 两侧 `GET /session` 同时变为 `online:false` |
| 4 | 广播 `session/invalidated` / `session/renewed` | ✅ | `curl -N -H 'last-event-id: 1' …/__events` 重放出两条事件 |
| 5 | 面板一键重连恢复数据 | ✅ | ego 实测：点击 `#reconnect` 后 `#auth-chip` 变「Z***8 · 已登录」、`#rows tr` = 10、`#notice` = 已用统一账号重连 |
| 6 | 重连冷却 5 分钟 | ✅ | 第二次 `POST {auto:true}` 返回 429 `retryAfterMs≈299956`；面板按钮文案变「请等待 5 分钟再重连」且 disabled |
| 7 | 显式退出后重连被拒（`logged-out`） | ✅ | `POST {auto:true}` → 409 `{reason:'logged-out'}` |
| 8 | 失效/重连载荷与日志不含 token | ✅ | `/session` 与事件只含掩码账号；单测断言公开视图无 token |
| 9 | 旧 `local-sessions.json` 一次性迁移且旧文件保留 | ✅ | `importLegacy` 单测通过；迁移日志写入宿主 stdout |
| 10 | 回滚开关回到每实例一份 | ⚠️ 未实测 | `TRELLIS_SHARED_SESSIONS=0` 代码路径已实现，未在运行环境切换验证 |

## 自动化测试

```text
node --test packages/server/test/plugin-*.test.js      → 163 pass / 0 fail
node --test packages/desktop/test/local-session.test.js →  9 pass
packages/desktop/test/{plugin-host,plugin-host-audit,secrets,plugins-zero-config}.test.js → 4/1/7/4 pass
node --test plugins/witops-core/test/index.test.js plugins/witops-core/test/detail-routes.test.js → 61 pass
```

## 前端（E2E）证据

ego 真实浏览器，页面 `http://127.0.0.1:4401/local-plugin/s/dev-local-plugin-secret/witops-core/panel`：

- 在线态：`#auth-chip="Z***8 · 已登录"`、`#login hidden=true`、`#reconnect hidden=true`、`#rows tr=10`
- 失效态（把共享会话文件置 `invalidAt` + `connection-lost` 后刷新）：
  `#auth-chip="未登录"`、`#reconnect hidden=false`、`#login-hint="登录状态已失效（可能在其他页面登录过）；可用统一账号重连，会结束其他 WitOps 会话。"`
- 点击重连后：`#auth-chip="Z***8 · 已登录"`、`#notice="已用统一账号重连"`、`#rows tr=10`、`#reconnect disabled=true`（冷却）

## 未覆盖

- 项 10 回滚开关未在运行实例上切换验证（代码分支 + 单测覆盖 legacy 模式）。
- 4403（client-web）页面未做 UI 实测：其 `/api` 指向远端 spec-board，本地 admin 口令不可用；宿主侧共享逻辑已由 4516 的 curl 验证。
- Windows 下共享目录 ACL（非 0600 语义）未单独验证。
