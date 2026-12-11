# 抑制新建任务的归属确认弹窗

## Goal

在多 taskSpace 项目（例如新 worktree）里用 CLI/Agent 新建的 planning 任务，不再弹出「任务归属需要确认」实时确认窗；上传门禁与页面「待归属任务」提示保留，任务开始（`task.py start` 补写 branch）后提示自动消除。

## Confirmed Facts

- 新建任务 `task.json` 的 `branch` 为空、`status` 为 `planning`（`.trellis/scripts/common/task_store.py:646`）；只有 `task.py start` 才按当前检出分支补写 `branch`（`.trellis/scripts/task.py:146-152`）。
- 归属推断失败时 `resolution.reviews.push(OwnershipReview{ reason: "TASK_OWNERSHIP_REQUIRED" })`（`packages/desktop/src-tauri/src/agent/task_sync/ownership_inbox.rs:928`），随后 `ownership_event`（`:533`）发出 `task_ownership_review` 实时事件，web 侧据此弹窗（`packages/web/src/desktop/LiveSyncControlDialog.tsx:171`）。
- pending 状态另有两条独立通道：cursor `ownership_pending`（`remember_ownership_reviews`，`ownership_inbox.rs:99`）与服务端 ownership-inbox（`sync_ownership_inbox`，`:625`），页面提示「待归属任务 N」来自后者（`packages/web/src/components/layout/project-rail/ProjectEntry.tsx:151`、`packages/web/src/features/board/OwnershipInboxPanel.tsx`）。
- 主检出单 taskSpace 项目命中「唯一 space 分支」推断（`ownership_inbox.rs:919`），本来就不弹；多 taskSpace 项目（新 worktree）下 planning 任务无任何可用证据，必弹。
- 设计依据：`.trellis/spec/backend/task-ownership-and-conflict-idempotency.md` §3（planning 空 branch 不得走当前分支兜底，防别分支遗留的未跟踪目录被静默认领）。

## Requirements

- R1：服务端对该任务**没有任何 claim**（`claims` 为空或缺失）且任务非 `in_progress` 的未归属任务，不触发实时归属确认弹窗，也不触发由该事件派生的系统通知。
- R2：R1 的任务仍被上传门禁拦住：不自动 `task.py set-branch`、目录不上传；cursor `ownership_pending` 与服务端 ownership-inbox 记录照旧，页面「待归属任务」提示照旧。
- R3：服务端有 claim 但证据冲突（多个显式 `taskBranch`、claim 分支不收敛）的任务，仍弹窗。
- R4：`in_progress` + claims 空 + 复核真实检出分支后的当前分支兜底行为不变。
- R5：单 taskSpace 项目的唯一分支推断不变。
- R6：手动打开的归属对话框（`list_task_ownership`）仍列出 R1 的任务，可手动归属或暂不处理。
- R7：R1 的任务执行 `task.py start` 补写 branch 后，下一轮同步自动清除待归属提示并恢复正常上传，无需用户手动操作。
- R8：不改 `.trellis/scripts`（CLI 行为不变），不改服务端接口与请求/响应结构。

## Acceptance Criteria

- [ ] AC1：新 worktree（服务端 `projectTaskSpaces` ≥ 2）里用 CLI 新建 planning 任务：不弹归属确认窗；页面项目入口显示「待归属任务 1」；该任务目录未被上传。
- [ ] AC2：对该任务执行 `task.py start` 后：页面提示消失，目录恢复正常同步上传。
- [ ] AC3：服务端对某任务返回冲突 claims（两个不同显式 `taskBranch`）：仍弹窗。
- [ ] AC4：`in_progress` 空 branch 任务仍按当前检出分支自动归属（现有用例 `in_progress_empty_branch_uses_checked_out_binding_branch` 保持通过）。
- [ ] AC5：现有 desktop 归属相关测试全部通过；用例覆盖「R1 任务不发射 `task_ownership_review` 事件但仍处于 pending / 门禁拦截」。
- [ ] AC6：`.trellis/spec/backend/task-ownership-and-conflict-idempotency.md` 同步描述新行为（Finish 阶段）。

## Out of Scope

- 放宽 planning 任务的自动归属（会打开静默认领风险）。
- 让 `task.py create` 记录 branch。
- 服务端 ownership-inbox 接口、页面提示样式与文案。

## Notes

- 轻量任务：PRD-only，不出 `design.md` / `implement.md`。
- 「系统通知与弹窗同源」是当前实现的既有事实（同一 `task_ownership_review` 事件），R1 按同源一并抑制。
