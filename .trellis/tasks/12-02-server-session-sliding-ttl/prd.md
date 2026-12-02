# 延长服务端会话过期时间并支持滑动续期

## 背景与问题

当前服务端会话有效期（`sessionTtlMs`）硬编码为 12 小时，且 `readSession()` 校验会话时仅更新 `last_seen_at`，不会延长 `expires_at`。导致桌面客户端或浏览器白天登录后，保持开启到第二天时必然因满 12 小时而过期（触发 401 跳转登录页，桌面端甚至会因此清空已保存密码并要求重新手动登录）。

## 核心目标

1. 将服务端默认会话有效期从 **12 小时**延长至 **7 天（168 小时）**，并支持通过环境变量覆盖。
2. 为活跃会话增加**滑动续期（Sliding Expiration）**，避免持续使用期间在固定时长后突然掉线。
3. 保持既有安全语义不变：已注销、已过期、账号禁用、管理员重置密码或修改密码撤销其他会话时，会话必须立即失效且不可被续期。

## 需求细节

### 1. 会话有效期配置（`packages/server/config.js`）
- 新增常量 `DEFAULT_SESSION_TTL_HOURS = 168`（7 天）与 `DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000`。
- `parseTeamConfig()` 支持通过环境变量 `TRELLIS_BOARD_SESSION_TTL_HOURS` 覆盖默认有效期：
  - 未设置或为空时，默认 `168` 小时（`sessionTtlMs = 7 * 24 * 60 * 60 * 1000`）。
  - 校验为 `1` 到 `8760`（1 小时至 365 天）之间的正整数，非法值启动报错（复用 `integerSetting`）。
- 在 `.env.example` 中补充 `TRELLIS_BOARD_SESSION_TTL_HOURS` 的注释与默认值说明。

### 2. 登录与会话默认值（`packages/server/team/auth.js`）
- 导出 `DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000`。
- `login()` 与 `createSession()` 的默认 TTL 由 `12 * 60 * 60 * 1000` 调整为 `DEFAULT_SESSION_TTL_MS`。

### 3. 活跃会话滑动续期（`packages/server/team/auth.js` 及调用点）
- 扩展 `readSession(db, token, options)`，支持可选参数 `{ slidingTtlMs = null, now = Date.now() }`（不传 `slidingTtlMs` 时保持只更新 `last_seen_at` 的向后兼容行为）。
- 当会话有效（`revoked_at IS NULL`、`expires_at > now`、`u.status = 'active'`）且满足现有写入节流条件（`!Number.isFinite(lastSeen) || now - lastSeen >= LAST_SEEN_WRITE_MS`，即每 5 分钟最多写一次库）：
  - 若传入了有效的正整数 `slidingTtlMs`：计算 `candidateExpiresAt = now + slidingTtlMs`，仅在 `candidateExpiresAt` 晚于当前 `expires_at` 时将 `expires_at` 顺延（避免配置缩短或时钟回拨导致意外提前过期），并与 `last_seen_at` 在同一条 `UPDATE user_session` 中落库。
  - 返回的 `session.expiresAt` 反映更新后的最新过期时间。
- 业务调用点传入 `config.sessionTtlMs` 启用滑动续期：
  - `packages/server/team/http/context.js` 中的 `readActor()` 调用 `readSession(db, token, { slidingTtlMs: config.sessionTtlMs })`。
  - `packages/server/team/http/routes/team.js` 中 `/api/board/events` SSE 鉴权回调调用 `readSession(db, token, { slidingTtlMs: config.sessionTtlMs })`。

### 4. 非目标（保持不变）
- 不修改 `sessionCookie()` 的 Cookie 属性（保持现有 `HttpOnly; SameSite=Strict`、不加 `Max-Age` 的既有契约，避免破坏既有 Cookie 单测与安全边界）。
- 不修改桌面端 `clear_desktop_session` / `forget_saved_password` 逻辑（如需调整另行立项）。

## 验收标准

1. **配置与默认值**：
   - 未设置 `TRELLIS_BOARD_SESSION_TTL_HOURS` 时，`parseTeamConfig().sessionTtlMs` 为 `7 * 24 * 60 * 60 * 1000`（7 天）。
   - 设置 `TRELLIS_BOARD_SESSION_TTL_HOURS=24` 时，`sessionTtlMs` 为 `24 * 60 * 60 * 1000`；设置为 `0`、负数、小数或超过 `8760` 时抛出明确配置错误。
2. **滑动续期行为**：
   - 活跃会话在距上次 `last_seen_at` 满 `LAST_SEEN_WRITE_MS`（5 分钟）后再次访问时，`last_seen_at` 与 `expires_at` 同步推进到 `now + slidingTtlMs`，且返回的 `expiresAt` 为最新值。
   - 在 5 分钟节流窗口内高频访问时，不重复写入数据库。
   - 会话已过期或已撤销（`revoked_at IS NOT NULL`）或用户已禁用时，`readSession` 返回 `null` 且不会续期。
3. **测试与检查**：
   - 新增/更新服务端单元测试覆盖默认 7 天 TTL、环境变量校验、滑动续期、节流不重复写库、过期/撤销会话不可续期。
   - 相关服务端测试套（`auth`、`config`、`team-cookie`、`team-board-events` 等）全部通过，变更文件通过 Prettier 与 ESLint 检查。
   - 完成本地 API E2E 验证（登录 + 校验会话有效期与活跃续期行为）并输出 `api-e2e-report.md`。
