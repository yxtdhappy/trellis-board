# Technical Design: 修复任务命令失败后任务永久停在「目标正在接管」

## 1. 现状与根因剖析

### 1.1 状态由谁写入

- `packages/server/team/task-control/leases.js:87`：`claim()` 在 `materialization_state === 'pending'` 时调用
  `statements.markTaskClaimed`。
- `packages/server/team/task-control/shared.js:394`（`markTaskClaimed`）：
  `materialization_state = 'claimed'`，并且当 `created_by_user_id <> assignee_user_id` 时
  `handoff_state = 'target_materializing'`。
- `packages/server/team/task-control/shared.js:261`（`updateTaskAssignee`）：改派时重置
  `materialization_state='pending'`、`materialized_*` 清空，`handoff_state` 置 `handoff_pending`
  （`created_by = assignee` 时 `none`）。这是 `claim` 之前唯一合法的「来源」态。

### 1.2 状态由谁清除

- 命令**成功**：`packages/server/team/task-control/tasks.js` 的 `completeCommand` 对 `create_task` 置 `none`，
  对 `assign_task`（`created_by <> assignee` 且 `assignee === 完成命令的 agent.userId`）置 `source_cleanup_pending`。
- 创建者 ack：`packages/server/team/task-control/handoff.js:89` 把 `source_cleanup_pending` 推进为
  `completed` / `source_cleanup_conflict`；且 `handoff.js:63` 限定 `row.created_by_user_id === agent.userId`。

### 1.3 缺口

`packages/server/team/task-command-service.js` 的 `complete()` 失败分支（改造前 568-580 行）只做了一条

```sql
UPDATE sync_task_command SET status = 'failed', error_text = ?, updated_at = ? WHERE id = ?
```

既没有回滚 `materialization_state` / `handoff_state`，也没有释放租约。于是：

1. Agent 领命令 → `claim` 写 `claimed + target_materializing`；
2. 命令失败（本次现场是 `LOCAL_DIRTY: 目标任务目录有未提交修改`）；
3. 目标客户端后续上传把 `materialization_state` 改回 `materialized`（`uploads.js` 的 isTargetWriter 分支），
   但 **`handoff_state` 保持不变**（`uploads.js:200` 明确只更新 materialization）；
4. 服务端没有任何 reset 通路 → `handoff_state='target_materializing'` 永久留存，`controlTaskVersion` 冻结，
   前端 `packages/web/src/lib/task-control.js:62` 持续渲染「目标正在接管」，`contentMaterialized` 恒 false。

`cancel()` 同样只写 `status='cancelled'`，缺口一致。

## 2. 方案设计

### 2.1 回滚目标态：回到 claim 之前，而不是「直接完成」

| 当前状态 | 回滚为 | 依据 |
| --- | --- | --- |
| `materialization_state='claimed'` 且无 `materialized_at/revision` | `pending` | `updateTaskAssignee`/`insertTask` 的初始态 |
| `materialization_state='claimed'` 且已有物化轮次 | `materialized` | 客户端已上传过正文，不应退回待物化 |
| `materialization_state` 其它值 | 不动 | 命令从未改变它 |
| `handoff_state='target_materializing'` 且 `created_by <> assignee` | `handoff_pending` | 与 `updateTaskAssignee` 改写派后的态一致，可再次 claim |
| `handoff_state='target_materializing'` 且 `created_by = assignee` | `none` | 自派没有来源副本需要清理 |
| `handoff_state` 其它值 | 不动 | 不覆盖 `source_cleanup_pending`/`completed` 等既有进度 |

不采用「失败即置 `none`」：会让创建者手里的旧副本永远不被清理（`handoff.js` 只在
`source_cleanup_pending` 才能 ack）。不采用「失败即置 `source_cleanup_pending`」：目标其实没物化成功，
却把清理义务压给创建者，且 ACK 会因轮次不符被 `HANDOFF_CYCLE_STALE` 拒绝。

### 2.2 单条 SQL 收敛（`resetFailedClaim`）

`packages/server/team/task-control/shared.js:408` 新增语句，用两个 `CASE` 表达上表，
`WHERE execution_task_key = ? AND (materialization_state = 'claimed' OR handoff_state = 'target_materializing')`
保证幂等：没有可回滚状态时 `changes = 0`，重复调用安全。

### 2.3 服务层入口（`rollbackCommandClaim`）

`packages/server/team/task-control/tasks.js:164`：

```js
function rollbackCommandClaim(executionTaskKey, { agentId = null, timestamp = now().toISOString() } = {}) {
  // 释放持有者租约（agentId 不匹配则不动，避免踢掉其他客户端）
  // 再执行 resetFailedClaim
}
```

- 租约只释放 `views.activeLease(executionTaskKey).agent_id === agentId` 的那一条；
- 通过 `task-control-service.js:30` 暴露给 `task-command-service`。

### 2.4 事务与并发守卫

- `packages/server/team/task-command-service.js:612-632`：失败分支改为
  `withTransaction(db, () => { 置 failed；必要时回滚 })`，与成功分支的事务语义对齐。
- `packages/server/team/task-command-service.js:579` 新增 `hasOtherActiveCommand()`：

  ```sql
  SELECT 1 FROM sync_task_command
  WHERE task_space_id = ? AND id <> ?
    AND status IN ('pending','delivered','running')
    AND json_extract(payload_json, '$.executionTaskKey') = ?
  ```

  用 `json_extract`（仓库 `database-migrations.js` 已有同类用法）避免给命令表加列。
- `packages/server/team/task-command-service.js:51` 新增 `commandExecutionTaskKey(row)`，
  从 `payload_json` 取 `executionTaskKey`（`create_task` 在入队事务里补写该字段），
  `sync_branch`/`refresh_status` 等无此字段的命令自然跳过回滚。
- `taskControl` 是可选注入（部分单测不传），调用点全部用 `taskControl?.rollbackCommandClaim?.(…)`。
- `cancel()`（`task-command-service.js:425-447`）复用同一守卫与回滚，对 `succeeded/cancelled` 仍提前返回幂等。

### 2.5 兼容性与风险

- 无表结构变更、无 API 字段变更，前端无需改动。
- 旧客户端不受影响：回滚只影响服务端控制面，客户端下次 `control.changed` 会看到 `handoff_pending`。
- 风险：若某任务的失败命令恰好与人工改派并发，`hasOtherActiveCommand` 只能防「有命令在跑」，
  不能防「改派把状态改成别的」；`resetFailedClaim` 的 `CASE` 与 `WHERE` 双重限定使这种交错最多是
  不回滚，不会写出非法组合。
- 风险：失败后回滚会让「失败的 assign 看起来从未发生」。这正是期望语义；审计仍能通过
  `sync_task_command.error_text` 与 `attempts` 追溯。

### 2.6 回滚（代码层）

`git revert` 本任务提交即可，或手工回退 4 处：`shared.js` 的 `resetFailedClaim`、
`tasks.js` 的 `rollbackCommandClaim`、`task-control-service.js` 的导出、
`task-command-service.js` 的失败/取消分支（回到单条 `UPDATE ... failed`）。

### 2.7 历史数据收敛

发布后，已卡住的行不会自愈。可用一次运维动作触发新逻辑：对任一 `failed` 命令调用
`POST /api/task-operations/:id/cancel`（`cancel()` 对 `failed` 行不提前返回，会走回滚分支），
任务即回到 `handoff_pending`，再由负责人客户端重试完成。

## 3. 影响面

- 服务端：`packages/server/team/task-control/{shared,tasks}.js`、`task-control-service.js`、
  `task-command-service.js`。
- 测试：`packages/server/test/team-task-commands.test.js`。
- 文档：`.trellis/spec/backend/desktop-realtime-sync.md`。
- 不改：数据库迁移、Web 端状态映射、桌面端 Rust。
