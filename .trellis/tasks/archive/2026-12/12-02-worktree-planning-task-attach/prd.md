# worktree 规划阶段空分支任务触发自动接入与展示

## Goal

允许已发现的 linked Git worktree 中、在基线之后新增且 `task.json.branch` 为空（`null` 或空串，典型为 `task.py create` 刚创建的 `planning` 阶段任务）的活动任务触发自动接入、首次上传并计入本地活跃任务可见性，使规划阶段任务能像主仓库一样正常出现在 Board 看板与 ProjectRail，无需等到 `task.py start` 补写分支后才显示。

## Background

- `task.py create` 创建任务时默认将 `task.json.branch` 设为 `null`，只有在进入实施阶段执行 `task.py start`（或手动 `task.py set-branch`）后才会填入当前分支名。
- 现有普通已绑定仓库的任务同步逻辑仅拦截“明确属于其他分支”的任务，对 `branch` 为空的 `planning` 任务放行同步；但 worktree 自动接入与可见性逻辑（原 `11-19-worktree-auto-attach`）强要求 `task.json.branch == worktree 当前分支`。
- 结果导致同一项目下若有两个 worktree 各自新建任务，已 `start` 的 worktree 任务能正常上板，而仍处于 `planning`（待 PRD 评审/待放行）的 worktree 任务停留在 `discovered` / `hidden` 状态，客户端完全不可见。

## Requirements

### R1 候选任务与待上传匹配规则

- 当 worktree 当前有明确分支名（非 detached HEAD，即 `branch_name` 非空）时，以下两类活动任务均视为匹配当前 worktree 分支：
  1. `task.json.branch == worktree 当前分支`；
  2. `task.json.branch` 为空（`null`、缺失或去除空白后为空串）。
- `task.json.branch` 明确为其他非空分支名的任务仍然忽略，不触发自动接入，也不进入待上传队列。
- 当 worktree 处于 detached HEAD（`branch_name` 为空）时，任何任务都不视为匹配，继续保持 `waiting_branch` / `hidden`，不触发自动接入。
- 基线过滤不变：已存在于 `baseline_task_dirs` 或 `tracked_task_dirs` 的任务不进入新增候选（因此基线继承的空分支任务不会触发自动接入）。
- 待上传队列清理（`retain_active_pending`）沿用同一分支匹配规则：仍存在且分支为空或等于当前 worktree 分支的待上传任务保留；已归档/删除或改为其他分支的任务从待上传队列移除。

### R2 活跃任务计数与可见性

- 已自动接入且完成首次上传的 worktree，在计算本地活跃任务数（`local_active_count`）以决定可见性时：
  - `task.json.branch == worktree 当前分支` 的活动任务计入活跃数（保留既有同分支继承任务计数行为）；
  - `task.json.branch` 为空的活动任务，仅当其**不在 `baseline_task_dirs` 中**或**已在 `tracked_task_dirs` 中**时计入活跃数；
  - 基线继承且从未被该 worktree 跟踪的空分支任务不计入活跃数，避免本 worktree 自身任务全部归档后仍被基线遗留的空分支任务误保活。
- `task.json.branch` 为其他分支的活动任务不计入活跃数。
- 当 worktree 处于 detached HEAD（`branch_name` 为空）时，活跃数为 0。

### R3 非目标与兼容性

- 不修改 `task.py` 或任何本地 `.trellis/tasks/**/task.json` 文件内容。
- 不改变服务端 API、数据库表结构或前端页面协议。
- 不改变手工接入 worktree（`auto_managed = false`）的行为，不改变基线初始化逻辑与已删除 worktree 自动解绑逻辑。
- 对已存在的 `worktree-registry.json` 条目（如当前处于 `discovered` / `hidden` 且 `baselineTaskDirs` 不包含新任务的 worktree），客户端升级重启或下一次 reconcile 时自动识别其空分支新任务并触发接入与展示，无需用户手工清理注册表。

## Acceptance Criteria

1. 在已发现且有明确分支名的 worktree 中新建一个 `branch: null`（`status: "planning"`）的基线后任务：
   - 能够进入 `candidate_task_dirs`，触发自动接入（`attach`）与首次上传，并在上传成功后使该 worktree 变为 `visible`。
2. 在同一 worktree 中存在基线继承的 `branch: null` 任务：
   - 不进入 `candidate_task_dirs`，不会触发自动接入；
   - 若该 worktree 因其他新任务接入后、将新任务归档删除且仅剩基线继承的未跟踪 `branch: null` 任务，本地活跃任务数应为 0（不误保活）。
3. 在 worktree 中存在明确属于其他分支（如 `branch: "main"`，而 worktree 分支为 `"feature/x"`）的新任务：
   - 不进入 `candidate_task_dirs`，不保留在 `pending_task_dirs`，也不计入 `local_active_count`。
4. 当 worktree 为 detached HEAD（`branch_name` 为空）时，即使存在 `branch: null` 的新任务：
   - `candidate_task_dirs` 为空，不触发自动接入，状态保持 `waiting_branch` / `hidden`。
5. `pending_task_dirs` 中包含 `branch: null` 的活跃任务时，`retain_active_pending` 不会将其误删；任务归档/删除或改为其他分支后才会被移除。
6. `packages/desktop/src-tauri` 相关单元测试覆盖上述场景且全部通过。
