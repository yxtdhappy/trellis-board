# 看板建任务/取消的现状机制（2026-12-04 实地核对，版本 v0.5.28）

## 调用链

```
POST /api/tasks                     packages/server/team/http/routes/tasks.js:149
  → taskCommands.enqueue(actor, {...body, commandType:'create_task'})
                                    packages/server/team/task-command-service.js:193
      - safeId(taskSpaceId) / requiredText(assigneeUserId) / idempotencyKey 校验
      - commandTarget(actor, taskSpaceId, assigneeUserId)  ← 权限与成员校验在这里
      - createPendingTask(actor.userId, {...payload})    task-control/tasks.js:46
          · readSpace(taskSpaceId) → project
          · 校验 assignee 是项目可写成员（否则 409 ASSIGNEE_NOT_WRITABLE）
          · INSERT INTO sync_task(materialization_state='pending', archived=0, ...)
      → INSERT INTO sync_task_command(status='pending')
  → 202 { operation: { id, status:'pending', payload } }

agent 领取 → claim（materialization_state='claimed'）→ 写文件 → completeCommand
                                    task-command-service.js:735-765
  → taskControl.completeCommand(...) → materialization_state='materialized'
  → onTaskControlChanged + events.notifyTaskControlChanged(taskSpaceId)
```

## 索引投影

`task-index/index-write.js:134-176`：扫描到的任务 + `taskControl.pendingTasks(taskSpaceId)` 一起进 `sync_task_index`；
`pendingTasks` 的 SQL（`task-control/shared.js:360`）是

```sql
SELECT * FROM sync_task
WHERE task_space_id = ? AND archived = 0
  AND materialization_state IN ('pending','claimed')
ORDER BY created_at, execution_task_key
```

所以 **pending 行只要存在就一定会出现在看板上**，与 repo 里有没有目录无关。

## 取消的现状

`task-command-service.js:417 cancel()`：
- 只 `UPDATE sync_task_command SET status='cancelled'`；
- 仅当命令已 delivered/running（`claimable`）时才 `rollbackCommandClaim`（claimed → pending / materialized）；
- **从不删除 `sync_task` 行** → 取消后卡片继续以 planning 投影。

## 为什么手工归档无效

`loader.js:143-149` 用 `path.relative(project.path, taskDir)` 生成 `relativeDir`，归档任务位于
`.trellis/tasks/archive/YYYY-MM/<dir>`，于是

```
pending  task_key: <space>::.trellis/tasks/12-04-<slug>
归档后  task_key: <space>::.trellis/tasks/archive/2026-12/12-04-<slug>
```

`index-write.js` 的 `desired.has(taskKey)` 去重按 task_key 比较，两者不相等 → pending 继续投影。

## 可用的刷新钩子

`completeCommand` 里已有先例：`onTaskControlChanged({taskSpaceId, executionTaskKey, reason})` +
`events.notifyTaskControlChanged(taskSpaceId)`。cancel 删除 pending 行后照此调用即可让索引立即重算，
无需等下一次仓库扫描。

## 相关测试

- `packages/server/test/team-task-commands.test.js` — 命令入队/领取/取消
- `packages/server/test/team-task-control.test.js` — sync_task 物化与投影
- `packages/server/test/task-location.test.js` — 任务定位（相对路径/taskKey）
