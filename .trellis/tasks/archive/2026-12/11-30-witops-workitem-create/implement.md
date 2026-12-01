# WitOps 需求关联任务/Bug API 总实施计划

## 阶段 1：API

1. 启动 `11-30-witops-create-api`。
2. 先捕获并验证项目模式 Bug 的真实 `bug/save + startFlow` payload、流程 key 和详情核验。
3. 完成宿主发现/token/task meta、需求上下文、预检、状态机、创建和核验。
4. 完成产品/项目任务与产品/项目 Bug 测试。
5. 完成本机 API E2E。

## 阶段 2：Skill

1. 在 API 契约冻结后启动 `11-30-witops-agent-skill`。
2. 完成 skill、CLI、7 个 Agent 安装和冲突保护。
3. 验证所有命令和错误引导。

## 阶段 3：集中审计

1. 在 API requestId 契约冻结后启动 `11-30-witops-agent-audit`。
2. 完成本机队列、设备凭据上传、Team Board audit_event、查询和 30 天保留。
3. 阶段 2 和 3 可并行，但涉及宿主文件时串行协调。

## 阶段 4：集成验收

1. 创建本地 Trellis 任务。
2. 用户提供有效需求号。
3. 预检并确认创建任务。
4. 预检并确认创建产品模式 Bug。
5. 预检并确认创建项目模式 Bug。
6. 核对 T/B 详情、所属需求、`meta.witops` 和 Team Board requestId。
7. 模拟 flow unknown 和 Board 离线补传。
8. 最终只执行一次完整测试/编译闭环。

## 最终验证

```powershell
node --test plugins/witops-core/test/*.test.js
node --test packages/server/test/agent-skill-service.test.js
node --test packages/server/test/plugin-real-task.test.js
node --test packages/server/test/team-witops-agent-audit.test.js
node --test packages/desktop/test/plugin-host.test.js
cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml plugin_host
yarn test
```

## 证据

- API 子任务 `api-e2e-report.md`
- Audit 子任务 `api-e2e-report.md`
- 父任务 `integration-report.md`
