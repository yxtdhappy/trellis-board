# WitOps 任务/Bug 创建 API 实施计划

## 实施顺序

### M0 项目模式 Bug 契约验证

1. 使用真实项目模式需求读取“新建缺陷”表单模型，确认保存字段、`bug/save` 与流程入参契约。
2. 捕获 `bug/save` 的业务字段、成功响应和 `startProcessInstanceById` 入参。
3. 用户提供测试数据并明确授权后，创建一条可识别前缀的测试缺陷，核验流程与详情。
4. 将脱敏请求/响应结构写入任务 research；未通过前不实现项目模式写路径。

### M1 宿主 API 与任务 meta

1. 增加 `ctx.tasks.updateMeta`。
2. `host.mjs` 增加 Agent token、发现文件、requestId、Host/Bearer/Origin 校验。
3. Rust 传入发现文件路径。
4. 补宿主鉴权、停止态和 meta 原子写测试。

### M2 需求上下文

1. WitOpsClient 增加需求详情、模块、人员、字典、流程方法。
2. 实现 `R...` 解析、模式判定、字段来源和安全上下文。
3. 补产品/项目模式和字段冲突测试。

### M3 预检与创建状态机

1. 实现任务/Bug payload，按需求模式选择 `productId` 或 `projectId`。
2. 项目模式 Bug 使用 M0 验证后的 `flag/projectId/storyId/flow`。
3. 实现 prepared/saving/saved/flow/verify 状态。
4. 实现 saveUnknown/flowStartUnknown/verifyPending 恢复。
5. 实现 payloadHash/幂等键。

### M4 路由和关联

1. 注册 status/requirement/catalog/preview/create/operation/link。
2. 校验 confirm、key 和 payloadHash。
3. 创建成功后调用 `task/updateMeta`。
4. 实现 linkPending 重试和冲突。

### M5 验证

1. 扩展 fixture：需求、任务 save、bug save、flow、detail。
2. 覆盖产品/项目任务和产品/项目 Bug。
3. 覆盖 flow 失败/未知、save 未知、verifyPending、重复提交。
4. 做本机 API E2E，记录请求、插件日志、平台 fixture/只读响应、state 和 task.json。

## 验证命令

```powershell
node --test plugins/witops-core/test/index.test.js
node --test packages/server/test/plugin-real-task.test.js
node --test packages/desktop/test/plugin-host.test.js
```

## 风险点

- 项目模式 Bug 契约未验证前必须暂停实现，不能照搬产品模式 payload。
- Agent 不能传 password/token。
- 创建状态 TTL 和 key 必须按用户隔离。
- 真实平台 dry-run 必须确认不发 save/startFlow。
