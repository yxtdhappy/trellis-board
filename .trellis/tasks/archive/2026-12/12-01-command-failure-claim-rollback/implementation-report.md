# Implementation Report: 12-01-command-failure-claim-rollback

## Summary

修复服务端任务命令（`create_task` / `assign_task`）失败或取消后控制面不回滚的问题：命令认领阶段写入的
`materialization_state='claimed'` 与 `handoff_state='target_materializing'` 此前没有任何清除通路，
任务会永久停在「目标正在接管」，既不能重试也不能清理（现场任务：`mdp-backend-service / dev`，
两条 `assign_task` 均因 `LOCAL_DIRTY` 失败）。

## Modified Files

- `packages/server/team/task-control/shared.js`：新增 `resetFailedClaim` 语句，用双 `CASE` 把
  `claimed → pending`（已有物化轮次则 `materialized`）、`target_materializing → handoff_pending`
  （`created_by = assignee` 时 `none`），`WHERE` 限定可回滚行，天然幂等。
- `packages/server/team/task-control/tasks.js`：新增 `rollbackCommandClaim(executionTaskKey, { agentId, timestamp })`，
  先在 `agentId` 匹配且活跃租约不在他人手上时定向释放租约，再执行 `resetFailedClaim`。
- `packages/server/team/task-control-service.js`：导出 `rollbackCommandClaim`。
- `packages/server/team/task-command-service.js`：新增 `commandExecutionTaskKey(row)` 与
  `hasOtherActiveCommand()`（`json_extract(payload_json,'$.executionTaskKey')`，不改表结构）；
  `complete()` 失败分支改为 `withTransaction` 内「置 failed + 守卫后回滚」；
  `cancel()` 同样回滚，并限制为 `agent_id` 存在且状态属于 `delivered/running/failed`。
- `packages/server/test/team-task-commands.test.js`：新增用例覆盖失败回滚、租约清零、`retry` 后重新
  claim、`cancel` 回滚。
- `packages/server/test/team-task-control.test.js`：新增守卫用例（缺 `agentId`、非持租约 Agent 不回滚）。
- `packages/server/test/team-gitless-http.test.js`：真实路由 `POST /api/task-operations/:id/cancel` 后断言
  未投递命令（`agent_id` 为空）取消不改写客户端合法获得的 `claimed`。
- `.trellis/spec/backend/desktop-realtime-sync.md`：补写命令失败/取消回滚契约（含三道守卫）与测试清单。

## Verification

- `node --test packages/server/test/*.test.js` → `tests 581 / pass 581 / fail 0`
- `node --test packages/server/test/team-gitless-http.test.js packages/server/test/team-task-commands.test.js packages/server/test/team-task-control.test.js`
  → `tests 43 / pass 43 / fail 0`
- `npx oxfmt --check`（改动文件）→ 全部通过；`packages/server/team/plugins/bindings.js`、
  `packages/server/team/plugins/host.js`、`packages/server/test/team-plugin-gating.test.js` 为既有格式告警，未改动
- `node scripts/test.mjs` 全量 → 843 通过 / 16 失败，失败均为 Trellis CLI 用例
  （`task.py create … failed: undefined`，本机缺 `python`、CLI 0.6.16 与项目 0.6.17 不匹配），与本改动无关
- API E2E：见 `api-e2e-report.md`（接口契约未变更，用 in-process 真实 HTTP 路由 + 服务层用例覆盖）

## Open Risks

- 回滚只覆盖「命令结束」的两条路径（失败、取消）。若命令停在 `running` 且租约过期而未提交结果，
  状态仍会保持 `claimed` 直到客户端重新 `claim` 或命令被取消——这与既有 `lease_expired` 语义一致，
  本次不改变。
- 历史上已经卡住的远端任务不会自愈，需要发布后对失败命令执行一次 `cancel`（见 `implement.md` §2.6）。
