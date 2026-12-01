---
mode: inline-self-check
agent: main-session
session: 01a22f3b-c46f-725f-82c6-9920233233e7
commit: ""
base: b5d8ff5f333896140c227d7270d46c1d39ae2f9f
scope: packages/server/team/task-control/shared.js,packages/server/team/task-control/tasks.js,packages/server/team/task-control-service.js,packages/server/team/task-command-service.js,packages/server/test/team-task-commands.test.js,packages/server/test/team-task-control.test.js,packages/server/test/team-gitless-http.test.js,.trellis/spec/backend/desktop-realtime-sync.md
diff: sha256:040581428e6291b1ebdcca0078cc0b3ae18b2fa4e2f011633f164ea99227e87f
---
# Check Report: 12-01-command-failure-claim-rollback

## Summary

PASS — 改动符合 `prd.md`、`design.md`、`implement.md` 与
`.trellis/spec/backend/desktop-realtime-sync.md` 契约；服务端 581 项用例全绿，改动文件格式检查通过，
全量测试剩余失败均为既有 Trellis CLI 环境问题。

## Changed Files

- `packages/server/team/task-control/shared.js`
- `packages/server/team/task-control/tasks.js`
- `packages/server/team/task-control-service.js`
- `packages/server/team/task-command-service.js`
- `packages/server/test/team-task-commands.test.js`
- `packages/server/test/team-task-control.test.js`
- `packages/server/test/team-gitless-http.test.js`
- `.trellis/spec/backend/desktop-realtime-sync.md`

## Verification

1. `node --test packages/server/test/*.test.js`
   - Result: `tests 581 / pass 581 / fail 0`
2. `node --test packages/server/test/team-gitless-http.test.js packages/server/test/team-task-commands.test.js packages/server/test/team-task-control.test.js`
   - Result: `tests 43 / pass 43 / fail 0`
   - 新增用例：
     - `命令失败或取消时回滚认领副作用，任务不会永久停在目标正在接管`
     - `回滚认领只由实际认领的 Agent 触发，不会误清他人认领或他人租约`
     - `Team HTTP 使用任务空间快照和在线 Agent 命令，不暴露旧 Git 路由`（新增取消路径断言）
3. `npx oxfmt --check packages/server/team packages/server/test .trellis/spec/backend/desktop-realtime-sync.md`
   - Result: 改动文件 0 告警；`packages/server/team/plugins/bindings.js`、
     `packages/server/team/plugins/host.js`、`packages/server/test/team-plugin-gating.test.js` 为既有告警（未改动）
4. `node scripts/test.mjs`（全量基线）
   - Result: 843 通过 / 16 失败；失败全部位于 `scripts/test/task-check-binding.test.js` 等
     Trellis CLI 用例，错误为 `task.py create … failed: undefined`，属既有环境问题
     （本机无 `python`，CLI 0.6.16 与项目 0.6.17 不匹配），与本次改动无交集。

## Spec Compliance

- 回滚目标态符合 `design.md` §2.1 映射表：`claimed → pending`（无物化轮次）/
  `claimed → materialized`（已有物化轮次）、`target_materializing → handoff_pending`（`created_by ≠ assignee`）/
  `→ none`（`created_by = assignee`），其它状态不动。
- 三道守卫符合 spec 契约：无并发进行中命令、`agentId` 非空、活跃租约不在他人手上。
- 未改表结构与 API 字段，前端 `packages/web/src/lib/task-control.js` 映射无需调整。

## Acceptance Criteria Checklist

- [x] AC1 失败后 `materialization_state` 回到 `pending`（或 `materialized`）、`handoff_state` 回到
      `handoff_pending`（创建者即负责人时 `none`）。
- [x] AC2 同一 `executionTaskKey` 仍有进行中命令时不回滚（`hasOtherActiveCommand` 覆盖）。
- [x] AC3 失败后活跃租约清零，可立即重新 `claim` 并重试成功（用例中 `retry` → 再 claim 通过）。
- [x] AC4 `cancel` 未完成命令同样回滚；`succeeded`/`cancelled` 命令保持幂等返回。
- [x] AC5 新增服务层、守卫、HTTP 路由三类用例。
- [x] AC6 `node --test packages/server/test/*.test.js` 581 项全绿。
- [x] AC7 `oxfmt --check` 对改动文件无告警。
- [x] AC8 spec 已更新（契约 + 测试清单）。
- [ ] AC9 远端发布后收敛历史卡住任务 —— 未执行：需要发布权限，作为发布后运维步骤留在 `implement.md` §2.6。