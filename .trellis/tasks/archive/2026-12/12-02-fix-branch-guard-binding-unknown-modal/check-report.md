---
mode: inline-self-check
agent: main-session
session: 3e2c0b6a-1d77-41d1-be56-144a2e22a0b0
commit: ""
base: c2f1a02bb9371d454e090e7cc0d87bfe3f4ae839
scope: packages/desktop/src-tauri/src/agent/task_sync
diff: sha256:cdcc75075a1908598bbe86e18d540d0df90c7f877f2f5872a460d00d0f6637be
---
# Check Report: 12-02-fix-branch-guard-binding-unknown-modal

## Scope Reviewed

- `packages/desktop/src-tauri/src/agent/task_sync/initial_sync.rs`
- `packages/desktop/src-tauri/src/agent/task_sync/bindings.rs`
- `packages/desktop/src-tauri/src/agent/task_sync/tests/bindings_watch.rs`
- `.trellis/spec/backend/desktop-agent-runtime.md`

## PRD & Spec Compliance

- **后台自动上传跳过非活跃绑定**：`TaskSync::upload_dirty` 在 `self.binding(task_space_id).await` 返回 `code::BINDING_UNKNOWN` 时与 `pull_task_space_tracking` 对齐，返回 `Ok(json!({ "skipped": true, "reason": "BINDING_INACTIVE" }))`，不作为同步错误上报。
- **后台错误上报收敛本地非活跃 `BINDING_UNKNOWN`**：`TaskSync::report_error` 通过 `should_suppress_inactive_binding_unknown` 仅对 `error.code == code::BINDING_UNKNOWN && error.server_code.is_none()` 的情况检查内存 `bindings`（`None` 或 `detach_pending`）与磁盘 `config.json`（无 `approved && !detach_pending` 绑定或 `last_error_code` 属于 `is_branch_guard_code`），命中时仅记 `WARN` 日志不发射 `task_sync_error`；`report_binding_error` 对 `assert_binding_branch` 返回的本地 `BINDING_UNKNOWN` 同步抑制模态弹窗。
- **保留真实异常与显式命令契约**：携带 `server_code` 的服务端 `BINDING_UNKNOWN`、活跃且未暂停绑定内部的本地 `BINDING_UNKNOWN`（如 epoch 耗尽），以及 `sync_task_directories` / `sync_deferred_tasks` 等显式命令的 `Err(BINDING_UNKNOWN)` 均保持原有行为；分支守卫 `task_sync_notice` 边沿提示与恢复后重提醒保持不变。
- **模块行数与拆分布局**：`initial_sync.rs`、`bindings.rs`、`tests/bindings_watch.rs` 均未超过 1200 行上限，无内联 `mod tests {`。
- **Spec 同步（Phase 3.3）**：已更新 `.trellis/spec/backend/desktop-agent-runtime.md`，补充后台非活跃/暂停竞态下的 `BINDING_UNKNOWN` 收敛契约。

## Verification

- `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml task_sync`：176 passed, 0 failed（304 filtered out）。
- `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml bindings_watch`：21 passed, 0 failed（含新增回归测试 `upload_dirty_skips_inactive_binding_without_error` 与 `report_error_suppresses_local_binding_unknown_when_inactive_or_paused`）。
- `cargo check --manifest-path packages/desktop/src-tauri/Cargo.toml --all-targets`：编译通过，未新增 warning。
- `git ls-files --eol`：修改的 Rust 文件均为 `i/lf w/lf`。