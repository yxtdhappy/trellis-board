# Implementation Plan: 修复任务命令失败后任务永久停在「目标正在接管」

## 0. 前置说明（重要）

用户在本任务创建**之前**（会话 m00537）明确要求「先修复代码来避免这个问题」，代码改动已经落到
工作区但**尚未提交**：`git status` 中 5 个文件为 modified。本任务的作用是补齐 Trellis 记录、
复核实现、跑完验证、走评审门、再提交与收尾。因此 Checklist 分为「已完成（待复核）」与「待执行」。

## 1. 已完成（待本任务复核）

1. **回滚语句** — `packages/server/team/task-control/shared.js:408` 新增 `resetFailedClaim`
   （双 `CASE` 回滚 `materialization_state` / `handoff_state`，`WHERE` 限定可回滚行，天然幂等）。
2. **服务层入口** — `packages/server/team/task-control/tasks.js:164` 新增
   `rollbackCommandClaim(executionTaskKey, { agentId, timestamp })`：先按 `agent_id` 定向释放活跃租约，
   再执行 `resetFailedClaim`；在 `tasks.js:185` 导出。
3. **服务装配** — `packages/server/team/task-control-service.js:30` 导出 `rollbackCommandClaim`。
4. **命令失败路径** — `packages/server/team/task-command-service.js:612-632`：失败分支包进
   `withTransaction`，置 `failed` 后按 `commandExecutionTaskKey(row)`（同文件 `:51`）与
   `hasOtherActiveCommand()`（同文件 `:579`，`json_extract` 查并发命令）决定是否回滚。
5. **命令取消路径** — 同文件 `:425-447`：`cancel()` 复用守卫与回滚，终态仍幂等返回。
6. **回归用例** — `packages/server/test/team-task-commands.test.js` 末尾新增
   「命令失败或取消时回滚认领副作用，任务不会永久停在目标正在接管」：claim → 失败 → 断言
   `pending/handoff_pending` + 租约清零 → `retry` → 再次 claim → `cancel` 回滚。
   （`node:sqlite` 行对象是 null 原型，断言前需转普通对象。）
7. **契约文档** — `.trellis/spec/backend/desktop-realtime-sync.md`：在控制面段落补写
   「命令失败与取消必须回滚 claim 写下的控制状态」契约，并在第 6 节测试清单补一条。

## 1.1 本任务复核阶段追加的加固（已完成）

8. **回滚权限守卫** — `packages/server/team/task-control/tasks.js` 的 `rollbackCommandClaim`
   现在要求 `agentId` 非空且活跃租约不在他人手上，否则直接返回 `{rolledBack:false}`；
   避免取消一条从未投递的队列表命令时误清客户端自己合法获得的认领
   （真实场景：命令 `agent_id` 为空，但目标 Agent 已按负责人身份 `claim` 并在物化）。
9. **取消路径守卫** — `packages/server/team/task-command-service.js` 的 `cancel()` 只在
   `row.agent_id` 存在且状态属于 `delivered/running/failed` 时才尝试回滚。
10. **HTTP 层回归** — `packages/server/test/team-gitless-http.test.js` 在真实路由
    `POST /api/task-operations/:id/cancel` 后断言：未投递命令被取消时
    `materialization_state` 保持 `claimed`、`handoff_state` 保持 `none`（锁住守卫生效）。
11. **守卫单测** — `packages/server/test/team-task-control.test.js` 新增
    「回滚认领只由实际认领的 Agent 触发，不会误清他人认领或他人租约」。
12. **API E2E 评估** — `api-e2e-report.md` 已写明覆盖范围、替代证据与未起 4402 实机联调的原因。

## 2. 待执行

1. **PRD/设计评审门（阻塞）**
   - 向用户汇报 `prd.md` / `design.md` / 本文件的要点与验收标准，等显式确认后方可
     `python3 ./.trellis/scripts/task.py start 12-01-command-failure-claim-rollback`。
   - 未经确认不得提交、不得推进状态。

2. **复核实现与契约一致性**
   - 逐条对照 `design.md` §2.1 的回滚映射表核对 `resetFailedClaim` 的 `CASE` 分支。
   - 确认 `hasOtherActiveCommand` 在 `create_task`（入队事务内补写 `payload.executionTaskKey`）
     场景下能命中同任务的重试命令。

3. **验证命令**

   ```bash
   node --test packages/server/test/team-task-commands.test.js
   node --test packages/server/test/*.test.js
   npx oxfmt --check \
     packages/server/team/task-command-service.js \
     packages/server/team/task-control/tasks.js \
     packages/server/team/task-control/shared.js \
     packages/server/team/task-control-service.js \
     packages/server/test/team-task-commands.test.js
   ```

   基线记录：服务端 580 用例全绿；`node scripts/test.mjs` 全量 843 通过 / 16 失败，失败集中在
   `scripts/test/task-check-binding.test.js` 一类 Trellis CLI 用例（`task.py create … failed: undefined`，
   本机 `python` 缺失、CLI 0.6.16 与项目 0.6.17 不匹配），与本改动无关，需在 check 阶段原样说明。

4. **接口 E2E 评估（trellis-api-e2e）**
   - 本改动未新增/变更任何 HTTP 路由或响应字段，只是既有 `POST /api/task-operations/:id/result`
     与 `/cancel` 的服务端副作用。
   - 结论：`api-e2e-report.md` 记为「not applicable」并写明原因；用 `node --test` 的命令级用例
     替代（覆盖同一执行路径：complete/cancel/retry + 数据库态断言）。

5. **提交**

   ```bash
   git add packages/server/team/task-control/shared.js \
           packages/server/team/task-control/tasks.js \
           packages/server/team/task-control-service.js \
           packages/server/team/task-command-service.js \
           packages/server/test/team-task-commands.test.js \
           .trellis/spec/backend/desktop-realtime-sync.md \
           .trellis/tasks/12-01-command-failure-claim-rollback
   ```

   - 提交信息建议：`fix(server): 回滚失败任务命令的认领状态`。
   - **必须把任务目录并入同一次工作提交**（项目 AGENTS.md 规则，否则 `task.py archive` 的
     自动提交会因源路径已移走而 `pathspec did not match`）。

6. **发布与历史数据收敛（需要发布权限）**
   - 远端 `spec-board.weintdata.cn` 发布后，对历史卡住任务的任一 `failed` 命令执行
     `POST /api/task-operations/:id/cancel`，触发回滚到 `handoff_pending`，再让负责人客户端重试。
   - 现场任务：`64715be4-d3e2-42c4-a5fa-6c00ef06d2f6`（taskSpace `5d8e81f2-c471-4173-946a-e836b47a1097`，
     任务 `mdp-backend-web / dev`）。

7. **收尾**
   - `python3 ./.trellis/scripts/task.py verify`（或 `/trellis-check`）→ `check-report.md`。
   - `python3 ./.trellis/scripts/task.py archive 12-01-command-failure-claim-rollback`。

## 3. Review Gates

| Gate | 触发点 | 不通过的处理 |
| --- | --- | --- |
| G1 PRD 评审 | 本文件汇报后 | 回到需求澄清，改 `prd.md`；不得 `task.py start` |
| G2 服务端用例全绿 | 验证命令 2 | 停止提交，修实现或补用例 |
| G3 格式检查 | 验证命令 3 | `npx oxfmt <file>` 后重跑 |
| G4 全量测试差异说明 | 验证命令 2 的全量运行 | 若出现**新增**失败则阻塞；仅既有 16 条失败可带说明放行 |

## 4. Rollback Points

- 提交前：`git checkout -- <5 个源文件>` 即回到修复前行为（无表结构变更，无需数据回退）。
- 提交后未发布：`git revert <commit>`。
- 已发布：revert 并重新发布即可；回滚后 `target_materializing` 会重新变成「不会自愈」，但不会
  写出非法状态组合（`resetFailedClaim` 的限定条件保证）。
