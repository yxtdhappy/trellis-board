# 看板任务下发防呆：强制声明目标项目 + 取消即撤回未物化卡片

## Goal

用两条服务端护栏，杜绝「建任务选错项目空间 → 看板留下无法删除的幽灵卡片」这一类事故：建任务必须声明目标项目并校验，取消建任务必须连带撤回未物化的卡片。

## Background

**事故（2026-12-04）**：从 `mdp-backend-service` 的既有任务反查 `taskSpaceId`，把 `mdp-backend-web` 的任务建到了 service 空间，服务端落下一张 planning 卡片（`execution_task_key = cb672f8a-…::r35872-quick-modeling-e2e-defects`），无法通过任何 UI/API 删除。

**机制**：
- `POST /api/tasks` → `enqueue({commandType:'create_task'})` → `taskControl.createPendingTask()` 写入 `sync_task`，`materialization_state='pending'`。
- 索引按 `readPendingTasks`（`materialization_state IN ('pending','claimed') AND archived=0`）把 pending 行投影成 planning 卡片（`task-index/index-write.js:134-176`）。
- `cancel()` 只把 `sync_task_command.status` 改为 `cancelled`，**不删** `sync_task` 行 → 卡片永久存在。
- 手工建同名目录再归档也无效：归档后 `taskKey` 变成 `<space>::.trellis/tasks/archive/YYYY-MM/<dir>`，与 pending 的 `<space>::.trellis/tasks/<dir>` 不再相等。
- 唯一干净路径是服务端删行或让 agent 真正物化，二者都不可由用户自助完成。

## Requirements

### R1 建任务必须声明目标项目

- `POST /api/tasks`（`packages/server/team/http/routes/tasks.js:149-154`）要求 body 带 `projectId`。
- `enqueue()`（`packages/server/team/task-command-service.js:193`）在解析出 `space` 后校验 `space.project_id === projectId`；不一致返回 400 `INVALID_INPUT`，错误信息带 `projectName` / `branchName` / space id，便于调用方自查。
- `assign_task` 走同一入口：`projectId` 可选，填了就必须与 space 一致（见 Decisions）。
- web 端：`CreateTaskDialog` 已有 `projectId` 状态（`packages/web/src/features/board/dialogs/CreateTaskDialog.tsx:59`），`onCreate` payload（`:247-256`）补 `projectId`；`useBoard.createTask`（`packages/web/src/hooks/useBoard.ts:419`）透传。

### R2 取消未物化任务时连带撤回

- `cancel()`（`packages/server/team/task-command-service.js:417`）：在同一事务内，若对应 `sync_task` 行满足 `materialization_state='pending' AND archived=0`，删除该行（新增 `deletePendingTask` statement，放在 `task-control/shared.js`）。
- 已被 agent 领取（`claimed`）或已物化（`materialized`）的行不删，保持现有 `rollbackCommandClaim` 语义。
- 删除成功后调用 `onTaskControlChanged({taskSpaceId, executionTaskKey, reason:'create_task_cancelled'})` 与 `events.notifyTaskControlChanged(taskSpaceId)`，让索引立即重算，卡片从看板消失（参考 `completeCommand` 的调用方式，`:735-765`）。
- 幂等：重复 cancel 仍返回 `idempotent: true`；行已不存在不报错。

### R3 文档同步

- 更新仓库根 `AGENTS.md`「看板任务下发（Team 服务端）」段落：说明幽灵卡片已由服务端护栏覆盖，清理路径改为「取消建任务即可撤回」。

## Non-goals

- 不做任务删除 UI、不做 pending 卡片的手动清理入口
- 不改归档语义与 `taskKey` 规则
- 不动管理端「移除分支」

## Decisions

- **2026-12-04：`assign_task` 的 `projectId` 改为可选。** 原计划与 `create_task` 一样强制必填。实现时确认：改派不会创建 `sync_task` 行（只更新既有行），缺 `projectId` 不可能产生幽灵卡片；强制必填要改 10+ 处测试与前端调用，收益与风险不匹配。因此 `create_task` 必填、`assign_task` 填了才校验。

## Edge cases

- **cancel 与 agent claim 并发**：删除语句带 `materialization_state='pending'` 条件并放在事务里；若已被 claim，不删，走现有 rollback。
- **老客户端不传 projectId**：直接 400（明确失败优于静默建错），web 与服务端同版本发布。
- **幂等键重复**：保持现有 `idempotencyKey` 语义不变。
- **跨分支**：同一项目不同分支是不同 task space，校验按 space 的项目判断，不按分支。

## Acceptance Criteria

- [x] 单测（`packages/server/test/team-task-commands.test.js`）：`projectId` 与 space 不匹配 → 400，且 `sync_task` 不新增行；匹配 → 202 且创建 pending 行
- [x] 单测：cancel 未物化任务 → `sync_task` 行被删除、索引查询不再返回该 taskKey；cancel 已 materialized 任务 → 行保留，仅命令状态变化
- [x] 单测：cancel 幂等（二次调用返回 `idempotent: true`，不抛错）
- [x] 回归：`node --test packages/server/test/team-task-commands.test.js packages/server/test/team-task-control.test.js` 全绿
- [x] 真实 HTTP 验证：缺 / 错 `projectId` 均 400 且不落库（`team-gitless-http.test.js`）；取消未交付命令后 `sync_task` 行被删除并触发索引刷新（服务层用例）

## References

- 路由：`packages/server/team/http/routes/tasks.js:149-154`
- 命令服务：`packages/server/team/task-command-service.js:193`（enqueue）、`:417`（cancel）、`:735-765`（completeCommand 的索引刷新）
- 任务控制：`packages/server/team/task-control/tasks.js:46`（createPendingTask）、`packages/server/team/task-control/shared.js:360`（readPendingTasks）
- 索引投影：`packages/server/team/task-index/index-write.js:134-176`
- 前端：`packages/web/src/features/board/dialogs/CreateTaskDialog.tsx:59,247`、`packages/web/src/hooks/useBoard.ts:419`
- 事故记录与规则：仓库根 `AGENTS.md`「看板任务下发（Team 服务端）」
