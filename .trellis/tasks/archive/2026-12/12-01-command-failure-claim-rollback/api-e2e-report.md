# API E2E Report: 命令失败/取消回滚认领状态

## 结论

**接口契约未变更**（无新增/删除路由，无响应字段增删），因此没有起独立 4402 实例跑真实 HTTP 链路；
改为在现有 **in-process HTTP 测试**（真实 `Runtime` + 真实路由 + 真实 SQLite）上覆盖本次改动的
可观测行为。命令失败路径的完整语义在服务层用例中覆盖。

## 覆盖到的真实 HTTP 路径

`packages/server/test/team-gitless-http.test.js`（测试名：`Team HTTP 使用任务空间快照和在线 Agent 命令，
不暴露旧 Git 路由`），新增断言位于 `POST /api/task-operations/:id/cancel` 之后：

| 请求 | 断言 |
| --- | --- |
| `POST /api/tasks`（agent 离线排队）→ `POST /api/agent/tasks/:executionTaskKey/claim` | `materializationState=claimed`、`leaseStatus=active`（已有断言） |
| `POST /api/task-operations/:id/cancel`（命令 `agent_id` 为空，从未投递） | `materialization_state` 保持 `claimed`、`handoff_state` 保持 `none`：未投递的队列命令取消不得回滚客户端自己获得的认领 |

这条断言锁定的是新增守卫：`cancel()` 只在 `agent_id` 存在且状态属于
`delivered/running/failed` 时才尝试回滚。

## 未走真实 HTTP 的路径与替代证据

| 路径 | 替代证据 |
| --- | --- |
| `POST /api/agent/commands/:id/result`（`status=failed`）回滚 | `packages/server/test/team-task-commands.test.js`「命令失败或取消时回滚认领副作用…」：claim → `complete(..., {status:'failed'})` → 断言 `pending` / `handoff_pending` + 租约清零 → `retry` → 再 claim → `cancel` 回滚 |
| 守卫（无 `agentId` / 租约在他人手上不回滚） | `packages/server/test/team-task-control.test.js`「回滚认领只由实际认领的 Agent 触发…」 |
| `assign_task` 的 `target_materializing` 分支（需要 `created_by ≠ assignee` + 真实上传） | 同上服务层用例：`createPendingTask(user-a → assignee user-b)` 即产生 `created_by ≠ assignee` |

## 未起 4402 实机联调的原因

- 4080/4402 实机联调需要真实 Agent 凭证、真实远端 `spec-board.weintdata.cn` 与 taskSpace 绑定；
  本次改动不涉及三端契约，起服务不会比 in-process Runtime 提供额外信息。
- 若后续要在真实环境验证「历史卡住任务收敛」，正确姿势是发布后对
  `64715be4-d3e2-42c4-a5fa-6c00ef06d2f6` 走一次 cancel（见 `implement.md` §2.6），
  那属于发布后运维验证，不作为提交前置条件。

## 命令

```bash
node --test packages/server/test/*.test.js
# tests 581 / pass 581 / fail 0

node --test packages/server/test/team-gitless-http.test.js \
          packages/server/test/team-task-commands.test.js \
          packages/server/test/team-task-control.test.js
# tests 43 / pass 43 / fail 0
```
