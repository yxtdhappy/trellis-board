# WitOps Agent 集中审计设计

## 1. 架构

```text
Agent CLI → 客户端 plugin host /agent/*
  → 生成 requestId
  → 转发 witops-core 并得到安全结果摘要
  → 写入本机持久队列 agent-audit-queue.jsonl
  → 后台上传 POST /api/agent/witops-audit
  → Team Board agentService.authenticate(Bearer device credential)
  → appendAuditEvent(action=witops_agent_api_call)
  → 现有 /api/admin/audit 查询
  → 每日清理 30 天前该 action
```

WitOps 凭据只留在 `witops-core`；Team Board 只接收脱敏调用摘要。

## 2. 设备鉴权材料

Rust `plugin_host::ensure_running()`：

1. 从 `ConfigStore` + `CredentialStore` 解密当前 Agent device credential。
2. 使用 `scope_ctx.server_url` 作为上传 base URL。
3. 写临时文件 `<scope>/audit-upload.json`，权限 `0600`：

```json
{
  "schemaVersion": 1,
  "serverUrl": "https://board.example.com",
  "credential": "<device token>"
}
```

4. 通过 `--audit-config-file` 传给 `host.mjs`。
5. 宿主启动时同步读入内存并删除临时文件；Rust ready 后再兜底删除。

无 Agent credential 时宿主正常启动，但 `auditUploadState=blocked`，队列保留并在 `/agent/status` 标记。

## 3. 客户端审计记录

宿主为 `/agent/*` 请求生成：

```json
{
  "schemaVersion": 1,
  "requestId": "uuid",
  "occurredAt": "2026-11-30T10:00:00.000Z",
  "pluginId": "witops-core",
  "pluginVersion": "2.1.0",
  "method": "POST",
  "endpoint": "/agent/create",
  "kind": "task",
  "stage": "completed",
  "result": "success",
  "httpStatus": 200,
  "upstreamCode": null,
  "durationMs": 1832,
  "idempotencyKeyPrefix": "sha256:abcd"
}
```

生成规则：

- `requestId` 优先使用合法 `x-request-id`，否则生成 UUID。
- `endpoint` 使用去掉 secret 后的插件相对路径。
- `kind` 只从请求 JSON 白名单提取。
- `stage` 优先取 `operation.stage`，创建错误再取 `detail.stage`，最后才用响应头/顶层 stage 兜底。只有 HTTP 202 或明确的恢复阶段（`saveUnknown`、`flowStartUnknown`、`verifyPending`、`linkPending` 等）记为 `pending`；`status`、`requirement`、`catalog`、`preview` 等成功读取记为 `success`。
- `idempotencyKey` 最多保留前 16 个字符；不得包含正文。
- 请求/响应解析失败仍记录通用失败摘要。

## 4. 本机持久队列

路径：`<plugin-host-data-dir>/agent-audit-queue.jsonl`。

- 每次请求回调后追加一行；正常退出前 flush。
- 最大 10,000 条或 10 MiB；超限先删除最旧的 `success`/`read` 记录，再删除最旧失败记录。
- 队列文件只含脱敏摘要，不含凭据和正文。
- 上传成功批次按 `requestId` 删除；写入新文件后 atomic rename。
- 宿主停止时尝试 flush 一次，不阻塞超过 2 秒。

## 5. 上传器

- 立即上传 + 5 秒去抖；固定慢重试最多每分钟一次。
- 每批最多 50 条，请求体最多 256 KiB。
- 使用 `Authorization: Bearer <device credential>`。
- 2xx 后确认删除；401/403 标记 blocked，不无限快速重试；5xx/网络错误保留退避。
- 上传不阻塞原 API 响应。
- 上传日志只记录 batch 大小、结果和 requestId 数量。

## 6. Team 服务端接口

`POST /api/agent/witops-audit`

请求：

```json
{
  "records": [
    {
      "schemaVersion": 1,
      "requestId": "uuid",
      "occurredAt": "ISO",
      "pluginId": "witops-core",
      "pluginVersion": "2.1.0",
      "method": "POST",
      "endpoint": "/agent/create",
      "kind": "task",
      "stage": "completed",
      "result": "success",
      "httpStatus": 200,
      "upstreamCode": null,
      "durationMs": 1832,
      "idempotencyKeyPrefix": "sha256:abcd"
    }
  ]
}
```

鉴权：

- 必须走 `agentService.authenticate(request)`。
- actor user/agent 完全由认证结果决定。
- 撤销设备、停用用户返回现有 Agent 鉴权错误。

校验：

- `records` 1..50。
- `requestId` 使用 `[A-Za-z0-9._:-]{8,128}`，与 Agent API 既有 `x-request-id` 契约一致；委托方未提供合法值时才生成 UUID。Team Board 持久化完整的最多 128 字符，不额外收窄为 UUID-only。
- `occurredAt` 不早于 30 天、不晚于当前时间 5 分钟。
- endpoint 必须匹配 `/agent/[a-z0-9/_-]+`。
- kind 枚举 `task/bug/unknown`；result 枚举 `success/failed/pending`。
- 字符串长度、数字范围和 detail 字段总量设上限。

## 7. 存储与幂等

复用 `audit_event`：

- `actor_user_id` / `actor_agent_id` 来自认证。
- `action = 'witops_agent_api_call'`
- `target_type = 'witops_workitem'`
- `target_id = requestId`
- `correlation_id = requestId`
- `detail_json` 存白名单摘要。

数据库 schema 从 v19 升到 v20，新增：

```sql
CREATE UNIQUE INDEX audit_event_witops_agent_request
  ON audit_event(correlation_id)
  WHERE action = 'witops_agent_api_call';
```

插入前按 action+correlationId 查重；唯一索引兜住并发重复。

## 8. 查询

复用现有：

- `GET /api/admin/audit`
- 现有管理员审计界面

这些事件按现有团队/项目权限和分页规则返回；本任务不新增前端页面。若 team_id 为空，由系统管理员审计范围可见。

## 9. 30 天保留

新建 `witops-agent-audit-retention.js`：

- 服务启动后执行一次。
- 每 24 小时执行一次，timer `unref()`。
- 删除条件：

```sql
DELETE FROM audit_event
WHERE action = 'witops_agent_api_call'
  AND occurred_at < :cutoff
```

- cutoff 为当前时间减 30 天。
- 清理失败只写 warn，不阻止服务启动。
- 服务 stop 时取消 timer。

其他 audit action 永不因该任务清理。

## 10. 文件改动

| 文件 | 改动 |
| --- | --- |
| `packages/desktop/src-tauri/src/plugin_host.rs` | 读取 Agent credential，写/清理审计临时配置 |
| `packages/desktop/plugin-host/host.mjs` | 读取审计配置、请求摘要、队列、上传器生命周期 |
| `packages/desktop/plugin-host/agent-audit.js` | 新增摘要、队列、上传客户端 |
| `packages/desktop/test/plugin-host.test.js` | 队列补传、鉴权、停止 flush、无 credential 状态 |
| `packages/desktop/src-tauri/src/plugin_host/tests.rs` | 临时审计凭据文件与清理测试 |
| `packages/server/team/http/routes/agent.js` | `/api/agent/witops-audit` |
| `packages/server/team/witops-agent-audit.js` | 校验、幂等、appendAuditEvent |
| `packages/server/team/witops-agent-audit-retention.js` | 30 天清理 |
| `packages/server/team/http.js` | 启动/停止 retention |
| `packages/server/database-sql/v20.js` / `database.js` | schema v20 索引 |
| `packages/server/test/team-witops-agent-audit.test.js` | 接口、幂等、权限、查询 |
| `packages/server/test/database.test.js` | v19→v20 迁移与索引 |
