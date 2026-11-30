# WitOps Agent 审计实施报告

## 范围

实现客户端 Agent API 的脱敏持久队列与异步上传、Rust 设备凭据短期文件接线、Team Board 集中审计接口、schema v20 幂等索引、管理员按 requestId 查询，以及仅针对 `witops_agent_api_call` 的 30 天保留清理。

不包含页面、WitOps 创建协议、真实 Team 环境写入或最终代码提交。

## 关键决策

- requestId 兼容现有 Agent API 的 `[A-Za-z0-9._:-]{8,128}` 约束，不额外收窄为 UUID；同一 requestId 在客户端覆盖旧摘要，在服务端保持首次落库。
- 客户端队列上限 10,000 条或 10 MiB；溢出先删除最旧普通记录，优先保留 `/agent/create` 与 `/agent/link` 的失败摘要。
- 网络/5xx 保留队列并每分钟重试；4xx 进入 `blocked`，避免无效请求快速循环。2xx 后按 requestId 原子重写队列并 ack。
- 审计详情只包含白名单字段：插件版本、端点、kind/stage/result、HTTP/平台码、耗时、需求号、T/B 编号和幂等键前缀。actor user/agent 完全由 Team Board 设备鉴权确定。
- 审计事件不绑定 Board project/team，`team_id` 为空，由系统管理员审计范围读取；普通团队管理员仍沿用现有权限规则。
- Rust 只把 Board 基址与当前 Agent 设备凭据写入 `<scope>/audit-upload.json`，宿主读到后立即删除。凭据不进入 argv、日志、队列或插件。
- Windows 无 POSIX `0600` 权限语义，依赖当前 Windows 用户隔离的数据目录；POSIX 下显式设置 `0600`。

## 文件改动

- `packages/server/database-sql/v20.js`
- `packages/server/database-sql/index.js`
- `packages/server/database-migrations.js`
- `packages/server/database.js`
- `packages/server/team/witops-agent-audit.js`
- `packages/server/team/witops-agent-audit-retention.js`
- `packages/server/team/audit.js`
- `packages/server/team/http.js`
- `packages/server/team/http/routes/agent.js`
- `packages/server/team/http/routes/admin.js`
- `packages/server/test/team-witops-agent-audit.test.js`
- `packages/server/test/database.test.js`
- `packages/server/test/database-v10.test.js`
- `packages/server/test/plugin-store.test.js`
- `packages/server/test/fixtures/database-v9-upgrade.js`
- `packages/desktop/plugin-host/agent-audit.js`
- `packages/desktop/plugin-host/host.mjs`
- `packages/desktop/test/agent-audit.test.js`
- `packages/desktop/test/plugin-host-audit.test.js`
- `packages/desktop/src-tauri/src/plugin_host.rs`
- `packages/desktop/src-tauri/src/plugin_host/tests.rs`
- `packages/desktop/src-tauri/build.rs`
- `.trellis/spec/backend/plugin-runtime.md`
- `.trellis/spec/backend/plugin-testing.md`
- `.trellis/spec/desktop/tauri-commands/index.md`
- `.trellis/tasks/11-30-witops-agent-audit/api-e2e-report.md`
- `.trellis/tasks/11-30-witops-agent-audit/research/audit-e2e.mjs`

## 验证

- 服务端审计、数据库迁移与插件存储：31 passed，包含系统管理员按 requestId 查询和普通成员 403。
- 桌面审计单测、真实插件宿主审计与既有插件宿主回归：8 passed。
- Team HTTP 与发布边界回归：6 passed。
- 真实本地 API E2E：通过。覆盖在线落库、管理员按 requestId 回读、Board 停机排队、宿主重启补传、队列清空、30 天保留和日志无测试设备凭据。
- `node --check`：本组改动的 JavaScript 全部通过。
- `yarn oxfmt --check`：本组纳入检查的 JS/JSON/Markdown 全部通过。
- `git diff --check`：通过。
- 未运行 Cargo/Tauri 构建、最终 `yarn test` 或真实 Team 审计上传；由主会话在所有并行子任务完成后统一执行一次最终闭环。

## 证据

- `.trellis/tasks/11-30-witops-agent-audit/api-e2e-report.md`
- `.trellis/tasks/11-30-witops-agent-audit/research/audit-e2e-evidence.json`
- `.trellis/tasks/11-30-witops-agent-audit/research/audit-e2e-host.log`
- `.trellis/tasks/11-30-witops-agent-audit/research/audit-e2e-server.log`

## 剩余风险

- Windows 临时审计文件无法使用 POSIX `0600`，只能依赖当前用户目录与 Windows 文件 ACL 默认边界。
- 4xx 上传失败会停在 `blocked`，需要用户重新登录、重新配网或修复服务端后重启宿主；这是有意的 fail-closed 行为。
- 尚未在真实 Team 环境上传测试审计，也尚未运行 Cargo/Tauri 编译。
