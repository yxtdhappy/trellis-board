# WitOps Agent 创建 API 真实 E2E

## 0. 测试拓扑

| 层 | 地址 / 进程 | 说明 |
| --- | --- | --- |
| 客户端插件宿主 | `127.0.0.1:49771`，隔离进程 PID `37052` | 使用当前工作区的 `host.mjs`，临时数据目录避免影响用户正在运行的 Board |
| 插件 | `witops-core` 2.2.0 | 复用现有插件持久化会话，未读取或输出 WitOps token |
| WitOps | `http://witops.weintdata.cn` | 产品需求 `R37097`；项目需求 `R37095` |
| 本地 Trellis | 临时 Git 仓库 `repo` | 四个 planning 任务用于验证 `task.json.meta.witops` 写回 |

桌面宿主从现有插件状态创建 SQLite 快照，真实 `/agent/status` 返回
`authenticated=true`、`auth.source=stored`、`userId=161`。测试请求使用宿主提供的短期
Bearer token；报告不记录 token、Cookie、Authorization、密码或完整请求正文。

## 1. 逐步证据

| # | 请求 | 响应摘要 | 对应日志 / 读回 | 结论 |
| --- | --- | --- | --- | --- |
| 1 | `GET /agent/requirement?code=R37097` | `code=R37097`、`storyId=37097`、`mode=product`、`productId=1285` | 平台详情重新读回一致 | ✅ |
| 2 | `GET /agent/requirement?code=R37095` | `code=R37095`、`storyId=37095`、`mode=project`、`projectId=752` | 平台详情重新读回一致 | ✅ |
| 3 | `GET /agent/catalog/dictionaries?kind=bug` | `bugReason` 39 项，含 `0/功能缺陷`、`001/代码逻辑错误` | `systemConfig/query` 使用 `configType=0,enabled=true` | ✅ |
| 4 | 四个 `POST /agent/preview` | 产品/项目任务和产品/项目 Bug 均 `missing=[]` | 预检无 save/startFlow 副作用 | ✅ |
| 5 | 产品任务首次创建，requestId `8d0c709b-f6d4-42f7-a430-84d94c69d9ba` | `202 VERIFY_PENDING`；平台已生成内部 id `173965`，`task/save` 未返回业务编号 | 日志：`stage=create / result=failed / VERIFY_PENDING` | 发现并修复 |
| 6 | 同幂等键重试产品任务，requestId `e7cd1bd4-b174-4e78-818c-03e8cd23cb82` | `200 completed`，`T173965` | 日志：`stage=completed / success`；详情流程实例 `98017550` | ✅ |
| 7 | 创建项目任务，requestId `85623624-5d73-415b-8ff1-806d7b13c5af` | `200 completed`，`T173966`、`projectId=752`、`storyId=37095` | 日志成功；详情流程实例 `98017705` | ✅ |
| 8 | 创建产品 Bug，requestId `4c963f88-429f-4e5a-88ad-4173efd5f14f` | `200 completed`，`B72944`、`productId=1285`、`storyId=37097` | 日志成功；详情流程实例 `98017783` | ✅ |
| 9 | 创建项目 Bug，requestId `972e4611-871a-4587-8c6d-2c63d6eefab2` | `200 completed`，`B72945`、`projectId=752`、`storyId=37095` | 日志成功；详情流程实例 `98017866` | ✅ |
| 10 | 重复提交项目 Bug 同一幂等键，requestId `b53dd76a-9671-4a66-ae61-b304e1ef8282` | `200 completed`、`resumed=true` | 按 `B72945` 查询列表 `total=1`，无重复记录 | ✅ |

插件日志摘录：

```text
2026-11-30T07:57:14.323Z requestId=e7cd1bd4... POST /agent/create kind=task stage=completed result=success
2026-11-30T07:57:30.910Z requestId=85623624... POST /agent/create kind=task stage=completed result=success
2026-11-30T07:57:47.028Z requestId=4c963f88... POST /agent/create kind=bug  stage=completed result=success
2026-11-30T07:58:03.261Z requestId=972e4611... POST /agent/create kind=bug  stage=completed result=success
```

## 2. 平台详情回读

| 类型 | 编号 | 需求 | 模式字段 | 模块 | 处理人 | 流程实例 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 产品任务 | `T173965` | `R37097 / 37097` | `productId=1285` | `4588` | 161 / 虞浩杰 | `98017550` | 待处理 |
| 项目任务 | `T173966` | `R37095 / 37095` | `projectId=752` | `2273` | 161 / 虞浩杰 | `98017705` | 待处理 |
| 产品 Bug | `B72944` | `R37097 / 37097` | `productId=1285`、`flag=2` | `4588` | 161 / 虞浩杰 | `98017783` | 待确认 |
| 项目 Bug | `B72945` | `R37095 / 37095` | `projectId=752`、`productId=null`、`flag=1` | `2273` | 161 / 虞浩杰 | `98017866` | 待确认 |

四个详情均满足：

- `sourceType=1`
- `priorityDicConfigCode=3`
- Bug 的 `categoryDicConfigCode=001`、`categoryDicConfigCodeName=功能缺陷/代码逻辑错误`
- Bug 的 `envDicConfigCode=1`、`envName=FAT`
- 项目模式 Bug 的实际 payload 为
  `flag=1, projectId=752, productId=null, storyId=37095, sourceType=1`
- 项目模式 Bug 使用流程 `process_sa4syvws`，未复用产品模式 payload

## 3. 本地 Trellis 写回

四个临时 planning 任务均写入了 `task.json.meta.witops`：

| 本地任务 | 平台编号 | 需求 | `syncStatus` |
| --- | --- | --- | --- |
| `repo::11-30-witops-agent-e2e-product` | `T173965` | `R37097` | `linked` |
| `repo::11-30-witops-agent-e2e-project` | `T173966` | `R37095` | `linked` |
| `repo::11-30-witops-agent-e2e-product-bug` | `B72944` | `R37097` | `linked` |
| `repo::11-30-witops-agent-e2e-project-bug` | `B72945` | `R37095` | `linked` |

## 4. 本轮发现并修复

1. `story/detail` 不接受 `{code}`；共享 `storyByCode` 已改为
   `{id: 需求数字, type: 3}`。
2. 任务保存响应可能只有内部 `id`，没有 `businessId/code`；核验现在可使用内部 id 调用
   `nodeTask/detail {id,type:4}`，再从详情取得真实 T 编号。
3. 缺陷原因不是 `bugCategory` 字典；Agent catalog 已改为
   `systemConfig/query {configType:0,enabled:true}` 并保留父子层级。
4. 首轮产品任务日志暴露了恢复阶段仍记为 `create` 的问题；独立检查已统一使用
   `error.detail.stage` 生成响应头和日志阶段，并补充 `saveUnknown`、`flowStartFailed`、
   `verifyPending` 回归。

## 5. 结论与未覆盖项

- 通过：产品/项目任务、产品/项目 Bug 均完成真实保存、流程启动、详情核验和 Trellis 关联。
- 通过：相同幂等键重复提交返回原结果，平台未产生重复 Bug。
- 未覆盖：页面视觉和人工交互；本任务验证的是接口链路，页面验收不属于本报告范围。
- 测试记录按用户授权保留在 WitOps，标题均带 `[Trellis Agent E2E]`。

## 6. 清理记录

- 隔离插件宿主及临时 Trellis 仓库已关闭并删除；临时目录内的会话/密钥副本已随目录清理。
- 真实平台测试记录按授权保留：`T173965`、`T173966`、`B72944`、`B72945`。
- 未删除或归档任何用户现有 Trellis 任务。
