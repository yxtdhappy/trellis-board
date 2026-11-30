---
mode: inline-self-check
agent: main-session
session: 9c4c7c76-c622-4c24-9eef-5af813ae6d99
commit: ""
base: a3d88948cd50638f6dda6f3024cd613354c3b80f
scope: packages/desktop/src-tauri/src/agent/task_sync.rs,packages/desktop/src-tauri/src/agent/task_sync/ownership.rs,packages/desktop/src-tauri/src/agent/task_sync/pull.rs,packages/desktop/src-tauri/src/agent/task_sync/watch.rs,packages/desktop/src-tauri/src/agent/task_sync/tests/ownership_projection.rs,.trellis/spec/backend/desktop-agent-runtime.md
diff: sha256:e9c250c32ec6031394070f449775ed827ba773acd1a4ce4ec7a5e04767c3137f
---
# Check Report: 11-30-fix-pull-ownership-epoch-race

## Summary

PASS — 所有改动符合 `prd.md`、`design.md`、`implement.md` 与 `.trellis/spec/backend/desktop-agent-runtime.md` 契约，桌面端 Rust `task_sync` 全量单元测试、Clippy 与改动文件格式检查全部通过。

## Changed Files

- `packages/desktop/src-tauri/src/agent/task_sync.rs`
- `packages/desktop/src-tauri/src/agent/task_sync/ownership.rs`
- `packages/desktop/src-tauri/src/agent/task_sync/pull.rs`
- `packages/desktop/src-tauri/src/agent/task_sync/watch.rs`
- `packages/desktop/src-tauri/src/agent/task_sync/tests/ownership_projection.rs`
- `.trellis/spec/backend/desktop-agent-runtime.md`

## Verification

1. `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml task_sync`
   - Result: `ok. 174 passed; 0 failed; 0 ignored`
   - 新增 4 个确定性回归单测全部通过：
     - `pull_retries_when_local_projection_epoch_invalidates_during_scan`
     - `local_metadata_groups_retries_when_global_projection_epoch_advances_during_scan`
     - `local_metadata_groups_fails_closed_without_retry_when_binding_deactivated`
     - `local_metadata_groups_exits_bounded_when_epoch_keeps_invalidating`
2. `cargo clippy --manifest-path packages/desktop/src-tauri/Cargo.toml --all-targets`
   - Result: 改动涉及的所有文件 0 warnings / 0 errors。
3. `rustfmt --edition 2021 --check`（改动文件）
   - Result: PASS。

## Acceptance Criteria Checklist

- [x] pull 扫描期间同任务空间并发触发 `invalidate_ownership_projection` 时，`local_metadata_groups` / pull 自动重试成功，不产生 `task_sync_error`。
- [x] pull 扫描期间其他绑定变动推进全局 `ownership_projection_epoch` 时，自动重试成功，不产生 `task_sync_error`。
- [x] pull 扫描期间当前 binding 停用/移除时，立即返回 `BINDING_UNKNOWN` 失败关闭，不进行无意义重试。
- [x] 持续高频失效超过重试上限（4 次）时，有界退出并返回 `BINDING_UNKNOWN`，无死循环或死锁。
- [x] 既有 `ownership_projection`、`pull_and_startup`、`bindings_watch` 等 174 项 `task_sync` 测试全部通过。