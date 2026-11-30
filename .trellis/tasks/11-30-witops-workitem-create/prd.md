# WitOps 需求关联任务/Bug API 创建能力

## Goal

让本机编码 Agent 根据用户提供的 WitOps 需求号，通过客户端 `witops-core` 统一 API 创建关联该需求的 WitOps 任务或 Bug，并把平台结果关联到本地 Trellis 任务。产品模式和项目模式都纳入范围；首版不创建 WitOps 需求，也不依赖浏览器 UI 或 MCP。

## Background

- `wit-witops` 已验证 `task/save` 与 `bug/save` 写接口及对应流程启动。
- 任务已验证支持产品模式和项目模式。Bug 的高层封装当前只回归过产品模式，但项目模式缺陷页真实存在；实施时必须先捕获并核验项目模式 `bug/save + startFlow` 契约，再进入正式实现。
- 需求详情可通过 `story.byCode` 获取产品/项目、模块、迭代、优先级、处理人等上下文，用于减少用户重复填写。
- 客户端插件宿主已支持 loopback HTTP、账号登录、缓存和任务文件关联。
- Team Board 服务端集中保存脱敏调用审计，保留 30 天。

## Requirements

### R1 创建类型与需求号

- 只创建任务和 Bug，不创建需求。
- `requirementCode=R...` 必填；需求不存在、详情编号不一致或不可读时停止。
- 任务和 Bug 都支持关联产品模式和项目模式需求。

### R2 需求上下文派生

- 根据需求号读取详情和 `storyId`，自动补齐产品/项目、模块、迭代、优先级、处理人和可继承排期。
- 用户显式字段优先；需求只补缺失值。冲突字段要求重新确认。
- 不允许 Agent 伪造 `storyId` 或从标题猜产品、模块、人员、字典编码。

### R3 预检与确认

- 创建前返回规范化 payload、需求摘要、字段来源、流程度、payloadHash 和幂等键。
- 正式创建必须携带 `confirm=true`、同一幂等键和 payloadHash。
- 用户未明确授权时不得写 WitOps。

### R4 幂等与恢复

- 保存、流程启动和详情核验分别记录阶段。
- 保存成功但流程失败/未知时允许查询与受控重试，不重复保存。
- 相同幂等键重复调用返回原结果；payload 变化时必须重新预检。

### R5 登录与账号

- skill 先检查插件是否启用；未启用时提示去 Board 插件页启用。
- 插件 WitOps 未登录时提示打开现有 WitOps 面板登录。
- Agent/CLI 不接收、不保存、不输出 WitOps 密码或 token。

### R6 本机 API

- API 支持 status、需求上下文、字段目录、预检、正式创建、状态查询和 Trellis 关联写回。
- API 仅绑定 loopback，使用独立短生命周期凭据、Host/Origin 校验和统一 requestId。
- 所有 WitOps 访问由插件内部 `WitOpsClient` 完成，不复制客户端实现。

### R7 跨 Agent

- 使用平台无关 skill + Node CLI 调用本机 API。
- 自动安装到 Board 支持的 Claude Code、Codex、OpenCode、Pi、OMP、Antigravity 和 DSH 技能目录。
- 不依赖 Playwright、浏览器插件、MCP 或最终用户 UI 操作。

### R8 集中审计

- Team Board 集中保存 status、需求解析、preview、create、flow、verify、link 等阶段的安全记录。
- 只记录 requestId、用户、设备、插件、需求号、目标类型、阶段、结果、耗时和真实 T/B 编号。
- 不记录正文、附件、token、密码、Cookie 或 Authorization。
- `witops_agent_api_call` 记录保留 30 天，不影响其他审计。

## Acceptance Criteria

- [ ] Agent 提供有效 `R...` 后可预检并创建关联需求的任务。
- [ ] 产品模式和项目模式需求都可预检并创建 Bug。
- [ ] 项目模式 Bug 的真实保存、流程启动和详情核验契约在编码前完成实测并记录。
- [ ] 需求派生字段和用户显式字段的来源可见，冲突不会静默覆盖。
- [ ] 相同幂等键不会重复保存或重复启动流程。
- [ ] 保存成功、流程失败/未知和核验失败都有可恢复状态。
- [ ] 创建成功后验证 T/B 编号、所属需求、标题、负责人、优先级和排期。
- [ ] Trellis `task.json.meta.witops` 自动写入平台编号、需求号和同步状态。
- [ ] 插件未启用、未登录、错误凭据和停止插件状态均有准确提示。
- [ ] 所有支持 Agent 使用同一 skill/CLI，不要求浏览器或 MCP。
- [ ] Team Board 可按 requestId 查询调用记录，离线补传和 30 天保留通过。

## Out of Scope

- 创建 WitOps 需求。
- 浏览器 UI 自动化、Playwright 环境和用户最终点击提交。
- 需求审批、任务转交、拆多任务批量操作和工时填报。
- MCP。

## Task Map

- `11-30-witops-create-api`：需求上下文、任务/Bug 预检、幂等创建、核验和 Trellis 关联。
- `11-30-witops-agent-skill`：跨 Agent skill、CLI、技能分发和调用流程。
- `11-30-witops-agent-audit`：客户端脱敏队列、Team Board 集中审计和 30 天保留。

## Integration Acceptance

- [ ] `R... → preview → confirm → flow → verify → meta.witops → Team Board audit` 全链路通过。
- [ ] 任务至少验证产品模式和项目模式需求；Bug 验证产品模式及项目模式拒绝分支。
