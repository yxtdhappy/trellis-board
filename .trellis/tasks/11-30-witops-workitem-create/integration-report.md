# WitOps 工作项创建集成报告

## 交付范围

- `witops-core` 提供仅限 loopback 的 Agent HTTP API，复用插件现有 WitOps 登录态。
- 支持按 `R...` 需求创建产品/项目模式任务和 Bug，不创建需求。
- 跨 Agent skill + Node CLI 自动安装到 Board 支持的 7 个 Agent 技能根，并在插件启动、仓库变化和定时 reconcile 时收敛。
- 本地 Trellis 任务仍由现有 Trellis workflow 创建；平台创建成功后写入 `task.json.meta.witops`。
- 桌面宿主将脱敏调用摘要排队上传 Team Board；服务端按设备身份幂等落库，仅保留 `witops_agent_api_call` 30 天。

## 真实平台验收

使用 `R37097`（产品模式）和 `R37095`（项目模式）完成受控创建与详情回读：

| 类型 | 编号 | 流程实例 | Trellis 关联 |
| --- | --- | --- | --- |
| 产品任务 | `T173965` | `98017550` | `linked` |
| 项目任务 | `T173966` | `98017705` | `linked` |
| 产品 Bug | `B72944` | `98017783` | `linked` |
| 项目 Bug | `B72945` | `98017866` | `linked` |

项目模式 Bug 已确认使用 `flag=1`、`projectId=752`、`projectModuleId=2273`、`storyId=37095`、`sourceType=1` 和流程 `process_sa4syvws`。缺陷原因来自 `systemConfig/query {configType:0,enabled:true}`，`001` 映射为“功能缺陷/代码逻辑错误”。相同幂等键重试不会重复创建。

详细证据见：

- `.trellis/tasks/11-30-witops-create-api/api-e2e-report.md`
- `.trellis/tasks/11-30-witops-agent-audit/api-e2e-report.md`

## 最终验证

- `yarn test --scope=all`：1018 tests，1003 passed，15 skipped，0 failed。
- 统一测试入口将 Node 测试并发限制为 4，避免插件宿主在本地/CI 高并发下出现非功能性超时。
- `yarn build --target=web`：通过。
- TypeScript `tsc -b --noEmit`：通过。
- oxlint：通过，仅有既有 warning。
- 本次变更文件 `oxfmt --check`、`node --check`、`git diff --check`：通过。
- 本地 Tauri/Rust 构建受当前机器 Cargo build-script 执行环境阻塞；客户端由 GitHub Actions Windows runner 构建和发布。

## 保留风险

- Windows 临时凭据文件依赖当前用户隔离目录和 Windows ACL，不具备 POSIX `0600` 语义。
- 真实 Team Board 集中审计上传只在本地服务完成 E2E；未向生产 Team 环境写入测试审计。
- 7 个 Agent 的技能根安装和共享根去重已自动验证，但未逐台重启所有真实 Agent 做人工加载验证。
- 限流为 Team Board 单进程内存实现；未来多副本部署需要共享限流存储。
