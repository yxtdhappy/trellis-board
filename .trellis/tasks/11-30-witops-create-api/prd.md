# WitOps 需求关联任务/Bug 创建 API

## Goal

在客户端 `witops-core` 中提供受保护的本机 HTTP API，根据需求号读取上下文，预检并幂等创建 WitOps 任务或 Bug，核验后写回 Trellis 任务关联。产品和项目模式都纳入范围。

## Background

- 写路径回到 API，不依赖浏览器或 Playwright。
- `task/save + process_frvvi6zu` 已验证产品/项目任务。
- `bug/save + process_sa4syvws` 已验证产品模式和项目模式。
- `story.byCode` 通过 `story/detail {id,type:3}` 读取需求上下文和 `storyId`。

## Requirements

### R1 需求号与模式

- `requirementCode=R...` 必填；按需求详情校验编号并读取 `storyId`。
- 任务和 Bug 都支持产品/项目模式。

### R2 需求派生

- 从需求详情补产品/项目、模块、迭代、优先级、处理人和可继承排期。
- 用户显式字段优先，需求只补缺失字段。
- 不允许伪造 `storyId`，不允许按名称猜字典/人员 ID。

### R3 预检

- `kind=task|bug`。
- 返回规范化 payload、字段来源、需求摘要、流程度、`payloadHash`、`idempotencyKey`。
- 预检不调用 save/startFlow。
- 项目模式 Bug 必须先确认真实 `flag=1`、`projectId`、`projectModuleId`、`storyId`、流程 key 和成功响应结构，再启用完整写路径。

### R4 幂等创建

- 正式创建必须 `confirm=true`，并回传同一幂等键和 payloadHash。
- 状态覆盖 `prepared`、`saving`、`saveUnknown`、`saved`、`flowStartUnknown`、`flowStartFailed`、`verifyPending`、`completed`、`failed`。
- 未知保存状态禁止直接重试；流程未知必须先核验再重试。

### R5 核验与 Trellis 关联

- 创建后用 `nodeTask/detail` 核验 T/B 编号、所属需求和关键字段。
- 请求可带 `taskKey`；成功后通过宿主受控 `ctx.tasks.updateMeta` 写回 `meta.witops`。
- 平台成功但写回失败返回 linkPending，重试写回不重复创建平台记录。

### R6 API 与登录

- API 仅通过本机插件宿主暴露，绑定 loopback。
- 使用独立短生命周期 Agent 凭据、Host/Origin 校验、requestId。
- 复用现有插件 WitOps 登录态；Agent API 不接收密码或 token。
- 插件未启用/未登录错误必须可区分。

### R7 审计上下文

- 请求生成 requestId；响应提供安全阶段元数据。
- 插件记录阶段事件，长期存储由审计子任务负责。
- 不记录正文、附件或任何凭据。

## Acceptance Criteria

- [x] 有效需求号可读取上下文并生成任务/产品 Bug 预检。
- [x] 产品/项目任务都能创建并核验关联需求。
- [x] 产品模式 Bug 可创建。
- [x] 项目模式 Bug 的真实保存/流程/核验契约已验证并实现。
- [x] 需求派生字段、用户字段及缺失字段来源完整。
- [x] 相同幂等键不重复保存/启动流程。
- [x] saveUnknown、flowStartFailed/Unknown、verifyPending 可恢复。
- [x] Trellis `meta.witops` 自动写回，冲突不覆盖。
- [x] 未登录、插件停止、错误凭据、错误来源被拒绝。
- [x] requestId 和阶段事件可供集中审计串联。

## Out of Scope

- 创建需求。
- 浏览器 UI/Playwright。
- skill/CLI 实现。
- 集中审计存储。

## Dependencies

- 下游：`11-30-witops-agent-skill` 使用本 API 契约。
- 下游：`11-30-witops-agent-audit` 使用 requestId 和阶段事件。
