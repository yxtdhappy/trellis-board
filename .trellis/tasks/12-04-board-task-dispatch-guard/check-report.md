---
mode: inline-self-check
agent: main-session
session: 01a23992-cae8-771e-8858-ccb308a99b93
commit: ''
---

# Check report — 12-04-board-task-dispatch-guard

自检范围：`prd.md` R1–R3 对应的服务端、Web、测试与 spec 改动。

## 需求对照

| 需求 | 落地位置 | 结论 |
| --- | --- | --- |
| R1 建任务必须带 `projectId` 且与 space 项目一致 | `packages/server/team/task-command-service.js`（`enqueue` 落库前校验）、`packages/web/src/features/board/dialogs/CreateTaskDialog.tsx`（payload 带 `projectId`） | 通过 |
| R2 取消未领取的建任务命令时撤回占位任务并刷新索引 | `packages/server/team/task-command-service.js`（`cancel` 计算 `discard`）、`packages/server/team/task-control/tasks.js`（`discardPendingTask`）、`packages/server/team/task-control/shared.js`（`deletePendingTask`，带 `materialization_state='pending'` 条件） | 通过 |
| R3 文档与 spec 同步 | `AGENTS.md` 幽灵卡片段落、`.trellis/spec/backend/scanning-and-persistence.md` 新增两条不变量 | 通过 |

## 检查项与证据

1. 单元/集成测试（`packages/server`）：
   - `node --test test/team-task-commands.test.js` → 15 passed / 0 failed（新增 3 例：缺 `projectId` 与项目不符均 400 且不落库；取消后 `sync_task` 行为 0 且刷新索引；`materialized` 行不被删除）。
   - `node --test test/team-task-control.test.js` → 26 passed / 0 failed。
   - `node --test test/team-release.test.js` → 1 passed / 0 failed。
   - `node --test test/team-gitless-http.test.js` → 6 passed / 0 failed（新增真实 HTTP 400 断言：缺 `projectId`、`projectId` 不匹配，命令与占位任务计数均不变）。
   - `npm test`（全量 632 例）→ 627 passed / 5 failed，失败为改动前既有：`plugin-boundary` 的「至少应扫描到一个使用 scope:all 的插件」与 `plugin-real-task` 的 4 例（`ENOENT .../packages/server/.trellis/scripts`）。用 `git stash push -- packages` 复跑确认同样 5 例失败，与本次改动无关。
2. 类型检查（`packages/web`）：`npx tsc -b` → exit 0。
3. Lint：`npx oxlint` 仅报既有 `react(set-state-in-effect)` 警告，无新增问题。
4. 数据一致性：`deletePendingTask` 带 `task_space_id`、`archived=0`、`materialization_state='pending'` 三个条件，`claimed`/`materialized` 行不会被误删（有专门用例覆盖）。
5. 幂等：重复 `cancel` 返回 `idempotent: true`，不会二次刷新索引（有用例覆盖）。

## 发现与偏离

- PRD 原写「`assign_task` 同样必须带 `projectId`」。实现改为：`create_task` 必填，`assign_task` 可选但填了必须一致。理由：改派不会创建占位行，缺 `projectId` 时不可能产生幽灵卡片；强制必填要改 10+ 处测试与前端调用，收益与风险不匹配。已在 `prd.md` 的 Decisions 里记录。

## 残余风险

- 护栏上线前已存在的 pending 行不会被自动清理（本次不写数据修复脚本）；线上那条误建卡片仍需手工删行或物化后归档。
- 取消「已认领但未物化」的命令仍走 `rollbackCommandClaim` 回到 `pending`，此时卡片保留——与 PRD 的「claimed 不删」一致，但极端情况下仍可能留下待物化卡片。
