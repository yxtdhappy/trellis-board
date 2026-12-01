# 修复任务命令失败后任务永久停在「目标正在接管」

## 背景

2026-12-01 排查 4403（Vite 代理 `http://spec-board.weintdata.cn/weint-spec-board`）时，任务卡
「mdp-backend-service / dev」持续显示控制状态「目标正在接管」，用户反馈「这个一直 pending」。

现场证据（历史只读查询，任务已不在卡住状态前记录）：

- `GET /api/task-operations?taskSpaceId=5d8e81f2-…`：两条 `assign_task` 为 `failed`
  （`64715be4-d3e2-42c4-a5fa-6c00ef06d2a4`、`0a7e5670-74a8-4439-befc-9100372472f8`，
  `errorText` 为 `LOCAL_DIRTY: 目标任务目录有未提交修改…`），一条 `succeeded`；没有任何 `pending`。
- `GET /api/tasks/query`：`handoffState=target_materializing`、`materializationState=materialized`、
  `leaseStatus=expired`、`controlTaskVersion=5`，负责人已是 `kanyifei`。

即：命令已经失败退出，任务却停在命令认领时的中间态，且没有任何 API 能把它推回。

## 目标

任务命令失败或取消后，控制面必须回到「该命令没有发生过」的可重试状态；任务不允许因为一次
失败请求而永久停在 `target_materializing`。

## 需求

- R1：`create_task` / `assign_task` 命令以失败结束时，回滚该命令 `claim` 阶段写入的控制状态：
  `materialization_state` 从 `claimed` 回到 `pending`（若已有物化轮次则回到 `materialized`），
  `handoff_state` 从 `target_materializing` 回到 `handoff_pending`（`created_by_user_id` 与
  `assignee_user_id` 相同时回到 `none`）。
- R2：回滚只在同一 `executionTaskKey` 不存在其他 `pending/delivered/running` 命令时执行，避免
  覆盖用户刚发起的并发重试。
- R3：回滚同时释放该任务的活跃租约（仅当持有者是失败命令的执行 Agent），使目标客户端可以立即
  重新 `claim` 重试，而不必等待租约自然过期。
- R4：`cancel`（取消未完成的运行中命令）与失败路径行为一致，避免「取消后任务卡住」。
- R5：失败/取消的状态回滚与命令状态更新在同一事务内提交；`taskControl` 未注入（单测简化路径）时
  不得报错。
- R6：把契约写进 `.trellis/spec/backend/desktop-realtime-sync.md`，并补自动化回归用例。

## 约束

- 不改数据库表结构与既有 API 响应字段，前端 `packages/web/src/lib/task-control.js` 的状态映射不变。
- 回滚目标必须是「`claim` 之前的状态」，不能直接置 `none` 或 `source_cleanup_pending`：
  前者会让创建者副本永不清理，后者会让创建者无端收到 handoff ack 义务。
- 不回滚「命令成功但索引未跟上」等 `4xx/5xx` 抛错路径：那些路径命令仍是 `running`，可重试，
  命令本身没有结束。
- 本次不实现「已有卡住数据」的自动收敛任务；历史数据由一次性运维动作修复（见 implement.md）。
- 交付必须走 Trellis 流程：PRD 确认 → `task.py start` → 实施记录/验证 → commit → archive。

## 验收标准

- [ ] AC1：命令失败后任务行回到 `materialization_state=pending`（或 `materialized`）、
      `handoff_state=handoff_pending`（创建者即负责人时为 `none`）。
- [ ] AC2：同一 `executionTaskKey` 仍有进行中命令时不回滚，进行中命令可继续执行。
- [ ] AC3：失败后活跃租约清零，目标客户端可立即重新 `claim` 并重试成功。
- [ ] AC4：`cancel` 未完成命令同样回滚，且对已是终态（`succeeded`/`cancelled`）的命令保持幂等。
- [ ] AC5：`packages/server/test/team-task-commands.test.js` 新增用例覆盖失败、取消、重试与租约释放。
- [ ] AC6：`node --test packages/server/test/*.test.js` 全绿（580+ 用例，0 失败）。
- [ ] AC7：`npx oxfmt --check` 对改动文件无告警。
- [ ] AC8：spec 文档更新，包含契约与测试清单条目。
- [ ] AC9：远端 `spec-board.weintdata.cn` 发布后，历史卡住任务可通过取消/重试恢复到可操作状态
      （需要发布权限，作为交付后的运维步骤记录）。
