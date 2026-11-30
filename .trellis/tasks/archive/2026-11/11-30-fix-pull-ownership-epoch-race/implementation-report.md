# Implementation Report: 11-30-fix-pull-ownership-epoch-race

## Summary

修复桌面端 pull 同步扫描本地任务索引期间，因并发 Git/文件 watcher 或其他绑定集合刷新推进 `projection_epoch` 导致误报「ownership 校验已失效」系统通知的竞态问题。

## Modified Files

- `packages/desktop/src-tauri/src/agent/task_sync/ownership.rs`：新增 `OwnershipRefreshOutcome`（`Updated` / `EpochStale`）并抽取 `refresh_ownership_index_binding_for_epoch`，保持既有严格 epoch 回写保护与 `refresh_ownership_index_binding_with_scan` 签名。
- `packages/desktop/src-tauri/src/agent/task_sync.rs`：重导出 `OwnershipRefreshOutcome`，新增 `#[cfg(test)]` 确定性测试 hook 与尝试计数。
- `packages/desktop/src-tauri/src/agent/task_sync/pull.rs`：在 `local_metadata_groups` 中对 `EpochStale` 与二次 `projection_epoch_matches` 失效实现有界重试（`LOCAL_METADATA_EPOCH_MAX_ATTEMPTS = 4`），重试前经 `assert_pull_binding_unchanged` 校验磁盘配置与内存绑定活性/身份，失活时立即失败关闭不重试。
- `packages/desktop/src-tauri/src/agent/task_sync/watch.rs`：将任务文件变更分支的 `invalidate_ownership_projection` 收口进 `task_space_sync_lock` 临界区，Git watcher 保持非阻塞。
- `packages/desktop/src-tauri/src/agent/task_sync/tests/ownership_projection.rs`：补充 4 项确定性回归单元测试。
- `.trellis/spec/backend/desktop-agent-runtime.md`：更新 `local_metadata_groups` 并发 epoch 重试与 watcher 临界区契约。

## Verification

- `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml task_sync` → `174 passed; 0 failed; 0 ignored`
- `cargo clippy --manifest-path packages/desktop/src-tauri/Cargo.toml --all-targets` → 改动文件 0 warnings / 0 errors
- `git ls-files --eol | rg 'i/crlf'` → 无 CRLF 文件

## Open Risks

- 无新增协议、落盘 schema 或锁顺序风险；若本地仓库在单次 pull 期间持续高频发生并发 epoch 失效超过 4 次，将按预期有界退出并返回 `BINDING_UNKNOWN`。
