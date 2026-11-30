# WitOps Agent 集中审计实施计划

## 前置条件

- `11-30-witops-create-api` 已提供 `/agent/*`、requestId 和安全阶段元数据。
- 不修改 WitOps 创建协议本身；若元数据不足，回流 API 子任务补充。

## 实施顺序

### M1 Team Board 存储与接口

1. 新增 schema v20 和 partial unique index。
2. 新增审计记录校验/幂等写入模块。
3. 在 agent 路由增加 `POST /api/agent/witops-audit`，复用设备鉴权。
4. 补数据库迁移、认证、批量限制、幂等和管理员查询测试。

### M2 30 天保留

1. 新增 retention 模块。
2. 在 Team runtime 启动后执行一次并注册 24 小时 timer。
3. stop 时取消 timer。
4. 测试 30/29 天边界并断言其他 audit action 保留。

### M3 客户端审计队列

1. `agent-audit.js` 实现安全摘要、JSONL 队列和原子 ack。
2. `host.mjs` 在 Agent API 请求前后生成摘要并异步写入队列。
3. 实现批量上传、退避、401/403 blocked、队列上限。
4. `/internal/health` 或 `/agent/status` 暴露审计上传状态。

### M4 设备凭据接入

1. Rust 从现有 CredentialStore 解密设备凭据。
2. 写 `audit-upload.json` 临时文件并通过参数传给宿主。
3. 宿主启动同步读取并删除；Rust ready 后兜底删除。
4. 测试无凭据、损坏文件、正常解密和文件清理，确保凭据不出现在日志/argv。

### M5 E2E 与回归

1. 启动本机 Team Board + 测试设备注册，触发 preview/create/result。
2. 验证客户端队列、上传请求、服务端 audit_event、管理员查询和 requestId。
3. 停止 Board，再创建一条调用，恢复后验证补传。
4. 构造 30 天前测试记录，执行 retention，验证仅 WitOps action 被删。
5. 报告写入 `.trellis/tasks/11-30-witops-agent-audit/api-e2e-report.md`。

## 验证命令

```powershell
node --test packages/server/test/team-witops-agent-audit.test.js
node --test packages/server/test/database.test.js
node --test packages/desktop/test/plugin-host.test.js
cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml plugin_host
```

完整 `yarn test` 与最终构建在所有子任务代码完成后执行一次。

## 风险点

- 设备凭据进入 Node 宿主内存是必要信任边界；不得进入 argv、日志、队列或插件。
- 队列溢出策略不得优先删除失败的写操作摘要。
- 唯一索引仅用于 WitOps action，不能改变其他审计事件的既有行为。
- 保留清理必须使用 action 过滤，禁止误删用户/项目/Agent 审计。
- 上传失败不影响业务响应；但必须能在健康状态中观察到 blocked/backlog。
