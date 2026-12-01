# WitOps Agent 调用审计与 30 天保留

## Goal

将客户端 `witops-core` 的 Agent API 调用脱敏后上传到 Team Board 集中审计，使用现有管理员审计查询展示，并仅对这类日志保留 30 天。

## Background

- Agent API 在客户端 loopback 插件宿主中执行，Team Board 服务端不会直接处理 WitOps 凭据或正文。
- 桌面 Agent 已有 Windows DPAPI/文件权限保护的设备凭据，Team API 已有 `Authorization: Bearer <deviceCredential>` 鉴权。
- Team Board 已有 `audit_event` 表和管理员审计查询，可复用事件模型，避免新增一套重复的审计页面。
- 所需日志是脱敏调用摘要，不包含请求正文、WitOps token、密码、Cookie 或 Authorization。

## Requirements

### R1 审计事件契约

- 每次 Agent API 调用使用同一个 `requestId` 关联客户端宿主、插件阶段和 Team Board 记录。
- 事件字段包含用户、设备/Agent、插件版本、方法、端点、工作项类型、阶段、结果、HTTP/平台错误码、耗时、幂等键前缀和发生时间。
- 服务端以自身设备鉴权结果确定 actor 用户/Agent，不信任客户端传入的用户 ID。
- 相同 `requestId` 重复上传必须幂等，不得产生多条审计记录。

### R2 客户端审计队列

- 客户端宿主为每个 `/agent/*` 请求生成安全审计记录，并写入持久化待上传队列。
- 队列容量有上限，溢出时丢弃最旧的非写入失败证据；高风险写操作失败记录优先保留。
- 上传成功后再删除对应队列记录；网络/Board 不可用时可重试，不能阻塞业务响应。
- 队列和宿主进程内不得出现 WitOps token、密码、Cookie 或完整请求正文。

### R3 设备鉴权上传

- 上传使用桌面 Agent 现有设备凭据 Bearer，不使用 Board 用户密码或 WitOps 凭据。
- Rust 通过临时受保护文件/受控启动参数向本机插件宿主提供审计上传地址与设备凭据；宿主读入内存后删除临时文件。
- Team Board 使用现有 `agentService.authenticate()` 鉴权；被撤销设备或停用用户必须拒绝上传。
- 上传端点有批次、单条大小和频率限制。

### R4 Team Board 集中存储

- 复用 `audit_event`，动作统一为 `witops_agent_api_call`。
- `correlation_id` 保存 `requestId`，并增加仅作用于该 action 的唯一索引保证幂等。
- `detail_json` 只保存白名单字段并再次脱敏，不接收任意客户端对象。
- 现有 `/api/admin/audit` 管理员查询可以按现有分页和团队权限读取这些事件。

### R5 30 天保留

- Team Board 每天清理 `action='witops_agent_api_call'` 且发生时间早于 30 天的记录。
- 清理不得删除登录、项目、Agent、归档、任务等其他 `audit_event` 类型。
- 清理任务需可重入、可观测，失败不影响服务启动。

## Acceptance Criteria

- [ ] Agent API preview/create/result 调用能生成同 requestId 的客户端队列记录和服务端审计事件。
- [ ] 服务端 actor 用户/Agent 由设备凭据确定，客户端伪造 userId 被忽略或拒绝。
- [ ] 相同 requestId 重传只保留一条审计记录。
- [ ] 有效设备凭据上传成功；错误、撤销、停用凭据返回 401/403 且不落库。
- [ ] 30 天前的 `witops_agent_api_call` 被清理，29 天前记录保留，其他 audit action 不受影响。
- [ ] 现有管理员审计接口能分页查询，并按现有团队权限隔离。
- [ ] Board 不可用期间业务请求保持原结果，恢复后队列自动补传。
- [ ] 日志、队列、数据库和接口均不包含 WitOps token、密码、Cookie、Authorization、完整正文或附件。
- [ ] 单元/集成测试覆盖认证、幂等、权限、队列重试、队列上限和保留清理。

## Out of Scope

- 新增审计管理页面；首版复用现有管理员审计视图/API。
- 将完整请求/响应正文保存到服务端。
- 通过 Board 用户密码或 WitOps 凭据上传日志。
- MCP 或 Agent skill 业务实现。

## Dependencies

- 前置：`11-30-witops-create-api` 提供 `/agent/*` 请求、requestId 和安全阶段元数据。
- 并行：`11-30-witops-agent-skill` 不依赖审计实现，但其调用必须被审计覆盖。
