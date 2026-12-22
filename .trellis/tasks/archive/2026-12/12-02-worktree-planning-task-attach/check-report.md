---
mode: inline-self-check
agent: main-session
session: 768cf9a9-82aa-49cb-8bcb-c7005f80dda2
commit: ""
base: 3dfb399fee7c3c0b20804ddc216f7de6e3784e6f
scope: packages/desktop/src-tauri/src/agent/worktree
diff: sha256:b2ec668a29f921c9ed524ec7b98406942617d153cc5262913a5574fb17a1221c
---
# Check Report: 12-02-worktree-planning-task-attach

## Scope Reviewed

- `packages/desktop/src-tauri/src/agent/worktree/discovery.rs`
- `packages/desktop/src-tauri/src/agent/worktree/mod.rs`

## PRD & Spec Compliance

- **R1 候选任务与待上传匹配规则**：`branch_matches_worktree` 在 `worktree_branch` 非空时同时匹配 `task_branch == worktree_branch` 与 `task_branch.is_empty()`；detached HEAD（`worktree_branch.is_empty()`）返回 `false`；其他非空分支返回 `false`。`matching_task_dirs` 与 `retain_active_pending` 共用同一判定函数，`candidate_task_dirs` 保持基线与已跟踪过滤不变。
- **R2 活跃任务计数与可见性**：`local_active_count` 在 detached HEAD 时返回 `0`；同分支任务继续计入；空分支任务仅在不在 `baseline_task_dirs` 或已在 `tracked_task_dirs` 时计入，防止未跟踪的基线空分支任务误保活。
- **R3 非目标与兼容性**：未改动 `task.py`、本地 `task.json`、服务端 API、数据库或前端协议；不影响手工接入与自动解绑逻辑。
- **Spec 复盘（Phase 3.3）**：`.trellis/spec/desktop/` 当前仅包含 `tauri-commands` 规范，本任务未增删或修改任何 Tauri command 与跨层契约，无需更新 `.trellis/spec/`。

## Verification

- `cargo fmt --manifest-path packages/desktop/src-tauri/Cargo.toml`：通过，已按 crate edition 格式化。
- `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml agent::worktree`：13 passed, 0 failed（新增/更新的空分支候选、detached HEAD、未跟踪基线空分支不计入、待上传队列保留空分支任务等用例全部通过）。
- `git ls-files --eol`：修改文件均为 `i/lf w/lf`。