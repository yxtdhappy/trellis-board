---
mode: independent
agent: trellis-check
session: 01a22b69-8a2a-7da1-b908-845a06e953a7
base: d2b45ade8869f6958204b64fa820f72d689aec07
scope: .trellis/spec,packages,plugins
diff: sha256:94d3a7d1bcca8847ef7a9807ac884cf52efa380768a62c7a3c0d335c7790a9d9
---
# WitOps Agent 审计独立检查报告

## Findings (fixed)

- File: `packages/desktop/plugin-host/agent-audit.js`
- Issue: `operation.ok === false` 被直接当成失败，导致 `saving`、`linkPending`、`verifyPending` 等可继续查询的阶段在审计中误记为 `failed`。
- Fix: 新增统一结果分类：`failed/flowStartFailed` 和非 2xx 为失败，只有 HTTP 202 或明确恢复阶段为 `pending`，成功读取和 `completed` 为 `success`；同时补齐 operation 的 kind、需求号回退。

- File: `packages/desktop/plugin-host/agent-audit.js`, `packages/desktop/plugin-host/host.mjs`
- Issue: 无 `operation` 包装的 `status/requirement/catalog/preview` 成功响应被整个当成 operation，非 `completed` stage 因而误记为 `pending`。
- Fix: 新增响应提取器，只有真实 `body.operation` 才作为 operation；读取类 200 响应现在记录真实 stage 和 `success`，并由真实插件宿主回归验证 `status` 为成功。

- File: `packages/desktop/plugin-host/agent-audit.js`, `packages/desktop/plugin-host/host.mjs`
- Issue: create 的 `SAVE_UNKNOWN`、`FLOW_START_FAILED`、`VERIFY_PENDING` 等错误真实阶段在 `detail.stage`，宿主只取顶层/响应头通用 `create`，集中审计无法按恢复阶段统计。
- Fix: stage 提取顺序改为 `operation.stage` → `detail.stage` → 响应头/顶层 stage → 路由兜底；`verifyPending` 记为 pending，`flowStartFailed` 等失败记为 failed。

- File: `packages/desktop/plugin-host/agent-audit.js`
- Issue: 上传遇到新增的 429 限流时被当作永久阻塞，且显式退避会被 5 秒 debounce 覆盖。
- Fix: 429、网络和 5xx 进入带退避的 `retry`；401/403 等不可重试 4xx 才进入 `blocked`。退避调度在 in-flight 状态结束后按目标延迟重新注册。

- File: `packages/desktop/plugin-host/agent-audit.js`
- Issue: 相同 `requestId` 更新时只改内存而继续追加文件，长期重复会产生多行和磁盘膨胀；队列写盘失败还会把已经成功的业务响应改成 502。
- Fix: 重复 `requestId` 原子重写为单行；队列读写失败被限制为 `QUEUE_IO`/`blocked` 审计状态并返回 `null`，不再向业务请求抛错。上传前同时清理超过 30 天的本地摘要，避免过期记录让整批上传永久 400。

- File: `packages/server/team/http/routes/agent.js`
- Issue: 审计上传端点只有批次和请求体大小限制，没有设计要求中的频率限制。
- Fix: 每个 Agent 设备每分钟最多 30 次上传，超出返回 429 `RATE_LIMITED`；客户端按退避保留队列。

- File: `packages/server/team/audit.js`
- Issue: 审计接口允许 128 字符 requestId，但通用写入逻辑只保存前 100 字符，长 requestId 会造成查询不一致和潜在唯一索引碰撞。
- Fix: `correlation_id` 保存完整允许长度 128；管理员按 requestId 查询已验证可回读完整值，129 字符会被 Team Board 拒绝。同步将审计 design 从 UUID-only 修正为 `[A-Za-z0-9._:-]{8,128}`，与 API/host 既有 `x-request-id` 契约一致。

- File: `packages/desktop/plugin-host/agent-audit.js`, `packages/server/team/http/routes/agent.js`
- Issue: 新增边界缺少回归，包括 pending 分类、429 退避、队列写盘失败隔离、上传限流、停用用户、停用设备和 128 字符 requestId。
- Fix: 补齐上述测试，并同步 `.trellis/spec/backend/plugin-runtime.md` 与 `plugin-testing.md` 的审计契约。

- File: `packages/server/team/task-space-index.js`
- Issue: `close()` 只终止扫描 Worker，没有等待 queue/inflight 投影 Promise；停止后错误分支仍可能访问数据库。重试等待中的 timer 被清理后也没有主动唤醒。
- Fix: 停止时唤醒重试等待、终止 Worker，并等待所有 queue/inflight Promise 收敛；停止中的错误分支不再读 DB，物化等待返回后先检查 stopped。Team runtime 在 `db.close()` 前因此能真正完成索引生命周期。

- File: `packages/server/team/archive-git-sync.js`
- Issue: 定时 `tick()` 是未跟踪的 `void` Promise，`stop()` 只等待 activeRuns，tick 的 finally/调度尾段可能在停止后继续访问 DB。
- Fix: 跟踪当前 tickPromise，在停止时等待其收敛；停止后不再注册下一次调度。

- File: `packages/server/test/team-release.test.js`
- Issue: 原测试只能依赖并行负载偶发触发停止竞态。
- Fix: 测试结尾启动一个未完成的 task-space 投影，断言 `taskSpaceIndex.close()` 返回前投影 Promise 已收敛，再走完整 runtime stop，形成确定性生命周期回归。

## Findings (not fixed)

1. Windows 没有 POSIX `0600` 强制语义。短期 `audit-upload.json` 依赖当前用户隔离目录和 Windows ACL；文件仍会由宿主读入后立即删除、Rust ready 后兜底删除。
2. 审计上传限流保存在服务进程内存中，当前单实例 Team Board 足够；未来若部署多副本，需要改用数据库或共享限流存储。
3. 未向真实 Team 环境上传测试审计，也未执行 Windows Tauri 实机验收；本任务仅验证本地 Team Board 与真实桌面宿主脚本链路。
4. 仓库级 `cargo fmt --check` 未通过，差异来自并行任务及既有文件；本审计新增 Rust 段已按 rustfmt 风格修正，完整 Cargo/Tauri 编译由主会话最终统一执行。
5. 跨任务：WitOps create 的 `errorResponse`、`runRoute` 和插件进程日志仍可能使用通用 `create` stage；审计宿主已从 `detail.stage` 恢复真实阶段，但直接响应体和插件日志的统一属于 `11-30-witops-create-api`。
6. 跨任务：集成审查发现 CLI 对 `WITOPS_AGENT_TOKEN_INVALID` 的本地宿主退出码仍需 skill 所有权任务确认；本次按边界未修改 skill/CLI。

## Verification

- Lint: pass。`yarn oxfmt --check` 对审计相关 17 个 JS/JSON/Markdown 文件通过；`node --check` 对宿主、审计接口和测试文件通过；`git diff --check` 通过。
- TypeCheck: pass（适用范围内）。JavaScript 项目没有独立 type-check 目标；Rust 完整编译未在子检查阶段执行。
- Tests: pass。
  - 服务端审计、数据库迁移、插件存储：31 passed。
  - 桌面审计、真实插件宿主审计及既有宿主回归：11 passed。
  - Team 发布边界：1 passed；子路径/代理：7 passed。
  - 本地 API E2E：通过。覆盖在线落库、管理员按 requestId 回读、Board 停机排队、宿主重启补传、队列清零、30 天定向清理和日志无测试设备凭据。
  - 响应分类回归：覆盖 status/requirement/preview/catalog 成功读取、`detail.stage` 的 verifyPending/flowStartFailed、operation linkPending，以及 128/129 字符 requestId 边界。
  - 生命周期定向回归：47 passed，包含 team-release、task-space index、taskSpace 管理和 archive-git-sync。
  - 全量 server 并行套件：577 tests，564 passed，13 skipped，0 failed；未再出现 database-is-not-open 异步活动。