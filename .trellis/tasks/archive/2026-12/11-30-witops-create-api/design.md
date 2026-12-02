# WitOps 任务/Bug 创建 API 技术设计

## 1. 边界

`witops-core` 负责：

- 按需求号读取需求上下文。
- 任务/Bug 的预检、幂等创建、流程启动、详情核验，覆盖产品和项目模式。
- 写入 Trellis `task.json.meta.witops`。
- 生成集中审计所需的 requestId 和安全阶段元数据。

不负责创建需求、浏览器 UI、skill/CLI 和 Team Board 存储。

## 2. API

基础路径 `/agent`：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/status` | 插件和 WitOps 登录状态 |
| GET | `/requirement?code=R...` | 按 `R...` 返回需求上下文 |
| GET | `/catalog/...` | 模块、用户、字典、流程 |
| POST | `/preview` | 只读预检 |
| POST | `/create` | 正式创建/恢复 |
| GET | `/operation?idempotencyKey=...` | 查询创建状态 |
| POST | `/link` | 重试 Trellis 关联写回 |

## 3. 需求上下文

`GET /requirement?code=R35888`：

```json
{
  "storyId": "35653",
  "code": "R35888",
  "title": "需求标题",
  "mode": "product|project",
  "productId": 1285,
  "projectId": null,
  "projectModuleId": 4365,
  "projectModuleName": "模块",
  "iterationId": null,
  "priorityCode": "3",
  "priority": "P2",
  "assigneeUserId": 161,
  "assignee": "张三",
  "dates": {}
}
```

模式判定：

- `projectId` / `flag=1` → 项目模式。
- `productId` / `flag=2` → 产品模式。
- 字段冲突或模式缺失 → `REQUIREMENT_MODE_UNKNOWN`。

## 4. 预检

`POST /preview`：

```json
{
  "kind": "task|bug",
  "requirementCode": "R35888",
  "fields": {
    "name": "标题",
    "categoryDicConfigCode": "1",
    "assignedToUserId": 161,
    "priorityDicConfigCode": "3",
    "expectStartTime": "2026-11-20",
    "expectCompleteTime": "2026-12-04",
    "description": "..."
  },
  "taskKey": "repo::11-30-example"
}
```

响应：

```json
{
  "kind": "task",
  "requirement": {},
  "payload": {},
  "fieldSources": {
    "projectModuleId": "requirement",
    "categoryDicConfigCode": "user"
  },
  "missing": [],
  "warnings": [],
  "idempotencyKey": "sha256:...",
  "payloadHash": "sha256:...",
  "process": {}
}
```

规则：

- 用户显式值优先；需求只补缺失字段。
- `storyId` 只来自需求详情。
- 项目模式 Bug 使用 `flag=1 + projectId + projectModuleId + storyId`，并保留 `sourceType=1`。
- preview 不调用 save/startFlow。

## 5. 创建状态机

```text
prepared → saving → saved → flowStarting → flowStarted
  → verifyPending → completed

saving → saveUnknown
flowStarting → flowStartUnknown | flowStartFailed
```

Store key：`agentCreate:<userId>:<idempotencyKey>`，TTL 7 天。

- 正式创建要求 `confirm=true`、同 key、同 payloadHash。
- saveUnknown 禁止直接重存。
- flowStartUnknown 需显式 `retryFlowStart=true`。
- verifyPending 只重试详情。
- completed 重复提交返回原结果。
- HTTP `202` 表示可恢复 pending，顶层返回 `ok=false`、`pending=true` 和真实 `operation.stage`；只有 `operation.ok=true` 代表全流程完成。
- 需求号必须转换为 `story/detail {id:数字,type:3}`，平台不接受直接发送 `{code}`。
- 任务 `task/save` 可能只返回内部 `id`；核验使用 `nodeTask/detail {id:savedId,type:4}` 读取真实 `businessId/code`。

## 6. WitOps 映射

WitOpsClient 新增：

- `story.byCode`
- `taskSave` / `storySave` 不开放 requirement create
- `bugSave`
- `projectModuleList`
- `userPage`
- `dictionary`
- `systemConfigQuery`
- `flowDefinitions`
- `startFlow`

任务：

- `type=5`
- `storyId` 来自需求
- `projectId` 或 `productId` 根据模式从需求派生

Bug：

- 产品模式：`flag=2 + productId + projectModuleId + storyId`
- 项目模式：`flag=1 + projectId + projectModuleId + storyId`
- 两种模式都保留 `sourceType=1`
- 缺陷原因目录来自 `systemConfig/query {configType:0,enabled:true}`；`001` 已确认对应“功能缺陷/代码逻辑错误”。

## 7. Trellis 关联

新增 `ctx.tasks.updateMeta`：

- 白名单仓库和任务目录。
- 原子合并 `meta.witops`。
- `taskKey` 首次创建后不可改绑；错误 key 的重试返回 `TRELLIS_TASK_MISMATCH`。

成功写入：

```json
{
  "type": 4,
  "typeName": "任务",
  "businessId": "170064",
  "code": "T170064",
  "source": "agent-api",
  "storyId": "35653",
  "storyCode": "R35888",
  "url": "...",
  "idempotencyKey": "sha256:...",
  "syncStatus": "linked"
}
```

## 8. 宿主 API 与审计上下文

- `host.mjs` 生成 Agent token，写 `plugin-agent-api.json`。
- URL 使用 secret path 下的 `/witops-core/agent`。
- Host/Bearer/Origin/运行状态校验。
- 每请求 requestId。
- 插件返回 `kind/stage/result/httpStatus/upstreamCode` 安全元数据。
- 集中存储由 `11-30-witops-agent-audit` 实现。

## 9. 文件

| 文件 | 改动 |
| --- | --- |
| `plugins/witops-core/create-workitems.js` | 需求派生、预检、状态机、核验 |
| `plugins/witops-core/witops-client.js` | 需求/写/流程/字典接口 |
| `plugins/witops-core/index.js` | `/agent/*` 路由 |
| `plugins/witops-core/test/*` | fixture 与三类路径 |
| `packages/server/plugins/task-service.js` | `updateMeta` |
| `packages/server/plugins/supervisor.js` / `sdk.js` | RPC |
| `packages/desktop/plugin-host/host.mjs` | 发现文件、token、requestId |
| `packages/desktop/src-tauri/src/plugin_host.rs` | 发现文件路径 |

## 10. 验证

- 产品/项目任务预检和创建。
- 产品 Bug 创建。
- 项目 Bug 真实创建、流程启动和详情核验。
- save/flow/verify 失败恢复。
- 同一 key 幂等。
- Trellis meta 幂等/冲突。
- 未登录、插件停止、错误来源和凭据。

## 11. 风险

- 项目模式 Bug 已用 `R37095` 正向验证完整 payload、流程 `process_sa4syvws` 和详情回读；平台保存与流程启动仍非单事务。
- 平台保存与流程启动非单事务。
- 需求字段命名存在兼容差异，需要 fixture + 真实只读探测。
