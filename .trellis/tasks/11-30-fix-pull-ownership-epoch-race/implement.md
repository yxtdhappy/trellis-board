# Implementation Plan: 修复 pull 同步期间 ownership 校验失效竞态报错

## Ordered Checklist

1. **拆分 `ownership.rs` 乐观锁 epoch 失效返回语义**
   - 在 `packages/desktop/src-tauri/src/agent/task_sync/ownership.rs` 中抽取内部刷新方法（区分 `Updated` 与 `EpochStale`），保留 `refresh_ownership_index_binding_with_scan` 对外签名与严格 epoch 写回守卫。
   - 如需支持确定性竞态单测，提供仅 `#[cfg(test)]` 可见的回调/hook 点（在扫描完成后、epoch 校验前触发一次回调），不污染生产逻辑。

2. **在 `pull.rs` 的 `local_metadata_groups` 实现有界重试**
   - 在 `packages/desktop/src-tauri/src/agent/task_sync/pull.rs` 中改造 `local_metadata_groups`：
     - 遇到 `EpochStale` 或二次 `projection_epoch_matches` 失败时，校验 `self.bindings` 中当前绑定身份未变且有效；
     - 绑定仍有效时在最大尝试次数（4 次）内重新读取 `projection_epoch` 重试，并输出低噪声 warn 日志；
     - 绑定已移除/变更/停用时立即失败关闭，不重试；
     - 重试耗尽时返回明确错误。

3. **收口 `watch.rs` 任务文件变更后的失效临界区**
   - 在 `packages/desktop/src-tauri/src/agent/task_sync/watch.rs` 中，当 `binding` 存在并持有 `task_space_sync_lock` 时，在释放锁前调用 `invalidate_ownership_projection`。

4. **补充单元测试与回归验证**
   - 在 `packages/desktop/src-tauri/src/agent/task_sync/tests/ownership_projection.rs`（或 `pull_and_startup.rs`）新增确定性单元测试：
     - 扫描期间同 `task_space_id` 触发 `invalidate_ownership_projection` -> `local_metadata_groups` 自动重试成功且不发射 `task_sync_error`；
     - 扫描期间全局 `ownership_projection_epoch` 递增（模拟其他绑定变更）-> 自动重试成功；
     - 扫描期间当前 binding 被停用/移除 -> 立即返回 `BINDING_UNKNOWN`，不重试；
     - 持续失效超过重试上限 -> 有界失败退出。

5. **执行验证与 Spec 更新**
   - 运行桌面端 Rust 定向与完整 `task_sync` 单元测试：
     ```powershell
     cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml task_sync
     ```
   - 运行 `cargo clippy` / `cargo fmt --check`（如有配置）检查改动文件。
   - 本次无服务端 API 接口变更，按 Trellis 后端任务规范在 `{TASK_DIR}/api-e2e-report.md` 记录 `not applicable` 及原因。
   - 在 `.trellis/spec/backend/desktop-agent-runtime.md` 补充 `local_metadata_groups` 遇到 `projection_epoch` 失效时的有界重试与绑定活性复核约定。

## Rollback Plan

- 所有改动局限在桌面端 Rust `task_sync` 内部模块与单测，无 schema 或接口变更，必要时可直接 `git checkout` 回退相关文件。
