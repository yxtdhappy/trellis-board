# 实施计划：插件会话总线

## 前置

1. 记录当前行为基线（只读，不改状态）：
   ```bash
   curl -s http://127.0.0.1:4517/s/<dev-secret>/witops-core/session
   curl -s http://127.0.0.1:4517/s/<dev-secret>/witops-core/mine   # 期望 401 connection-lost（可复现）
   curl -s http://127.0.0.1:4516/s/<web-secret>/witops-core/session
   ```
2. 备份现状：`.`worktree/data/plugin-host-dev/local-sessions.json`、`data/plugin-host-web/local-sessions.json`（只读复制到任务 `research/`，不提交）。

## 步骤（按依赖顺序）

1. **共享存储模块** `packages/server/plugins/session-store.js`
   - 新增 `openSharedStore({ dir, now })`：`get/put/patch/remove/list`，每条记录一个 `<sha256(key)>.json`，0600，tmp+rename；
   - 键 `userId|systemId|account`；记录字段见 `design.md` D1；
   - 保留旧 `createSessionStore` 与 `maskAccount` 导出；补 `README`/注释说明两种存储的关系。
2. **宿主适配层** `packages/desktop/plugin-host/local-session.mjs`
   - `handle()` 的 GET/POST/DELETE 改走共享 store；`GET` 返回新增 `invalidReason`、`renewCooldownMs`；
   - 新增 `invalidate({ pluginId, reason })`（标记 invalidAt / 清 token）、`renew({ pluginId })`（单次+5min 冷却+一次 `auto()`）；
   - `DELETE` 写 `loggedOutAt`；手动登录成功清 `loggedOutAt` 与 `invalidAt`；
   - 启动迁移：`local-sessions.json` → 共享记录（按插件清单 `systemId`，缺省退化为 pluginId）。
3. **内核能力**（宿主进程）`packages/server/plugins/core-capabilities.js`
   - 已实现 `sessions.status` / `sessions.invalidate`（注入宿主 store 句柄），权限沿用 `capabilities:call`；
   - 选择宿主核心能力而非 accounts-core，原因见 design.md D4（进程边界与唯一写入方）。
4. **`host.mjs` 转发层**
   - `forwardPanel()` 结果增加 `detectSessionClaim()`（401/403 且 `detail.reason === 'connection-lost'`）；
   - 命中后 `localSession.invalidate(...)` + `supervisor.publish('session/invalidated', …)`；
   - `POST /session {auto:true}` → `localSession.renew(...)`；`session/renewed` 广播；
   - 面板直接访问 `/session/auto` 仍 404。
5. **插件路由** `plugins/witops-core/server/routes/index.js`
   - `GET /auth` 透出 `invalidReason`、`renewCooldownMs`；
   - `host-auth.js` 的 `expired()` 保留文案，但消息改为区分原因（`connection-lost` → 可一键重连）。
6. **面板** `plugins/witops-core/panel/core/{helpers,events}.js`
   - `renderAuth()` 新分支：一键重连 / 暂不重连 / 统一账号未配置；
   - `events.js` 增加 `reconnect` 动作与 `bridge.onEvent('session/invalidated'|'session/renewed')`。
7. **（已合并进步骤 3）** `sessions` 核心能力不需要 accounts-core 参与。
8. **文档**：`.trellis/spec/backend/plugin-runtime.md` 增补会话契约；`.worktree/.agent/docs/50-plugins.md`
   补「单会话平台 → 共享会话」与回滚开关；`plugins/witops-core/README.md` 更新登录/重连说明。

## 验证命令

```bash
# 单测
node --test packages/desktop/test/local-session.test.js
node --test packages/desktop/test/plugin-host.test.js
node --test plugins/witops-core/test/
node --test packages/server/test/plugin-*.test.js   # 若改了 core-capabilities

# 共享会话（两实例）
./.worktree/dev-all.sh restart
curl -s http://127.0.0.1:4516/s/web-local-plugin-secret/witops-core/session
curl -s http://127.0.0.1:4517/s/dev-local-plugin-secret/witops-core/session   # expiresAt 必须一致
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4517/s/dev-local-plugin-secret/witops-core/mine
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4516/s/web-local-plugin-secret/witops-core/mine

# 失效广播（另起一处登录踢掉 token，然后）
curl -N "http://127.0.0.1:4517/events?topics=session&authorization=Bearer%20dev-local-plugin-token" | head -20

# 一键重连（面板动作的等价请求）
curl -s -X POST -H 'content-type: application/json' -H 'authorization: Bearer web-local-plugin-token' \
  -d '{"auto":true}' http://127.0.0.1:4516/s/web-local-plugin-secret/witops-core/session

# 冷却
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' \
  -H 'authorization: Bearer web-local-plugin-token' -d '{"auto":true}' \
  http://127.0.0.1:4516/s/web-local-plugin-secret/witops-core/session   # 期望 429

# 回滚开关
TRELLIS_SHARED_SESSIONS=0 ./.worktree/scripts/plugin-host.sh web restart
```

页面侧（ego）：4403 打开插件面板 → 失效时显示「连接已断开，可用统一账号重连」→ 点击后列表恢复；
4401 同 token 也恢复，不再出现两页轮流失效。

## 检查门

- 步骤 1–4 完成且 `local-session.test.js` 绿之前，不改面板（步骤 6）。
- 共享文件迁移只允许单向（旧 → 新），迁移代码要有 `--dry-run` 输出条数。
- 事件/能力实现不能把 token 写进 payload 或日志：用 `rg -n "token" packages/desktop/plugin-host/local-session.mjs` 自查新增行。
- 报到前跑：`bash -n`（若改脚本）、单测、上面 curl 全套，并把输出摘要写进 `research/`。

## 回滚点

1. 共享存储：`TRELLIS_SHARED_SESSIONS=0` 或 `--shared-sessions-dir ""` 立即回到每实例 `local-sessions.json`；
2. 面板：`renderAuth()` 新分支之外保留旧手输密码路径，面板可单独回退；
3. 提交粒度：模块（1–2）→ 宿主（3–4）→ 插件与面板（5–6）→ capability（7）+ 文档，任一提交可独立 revert。
