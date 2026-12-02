# 技术设计：修复分支守卫暂停绑定时并发同步误报 BINDING_UNKNOWN 弹窗

## 1. 根因链路

以 2026-12-02 `mdp-backend-web`（`feature/ladyfish` worktree，taskSpace `d25af21e-aa16-4054-889f-0314664b13e8`）rebase 现场为例：

1. `git rebase` 将 worktree 临时切为 detached HEAD。
2. `prepare_bindings` -> `select_bindings`（`task_sync/bindings.rs:303-321, 375-395`）校验分支时触发 `assert_binding_branch` -> `DETACHED_HEAD`：
   - 持久化 `last_error_code = "DETACHED_HEAD"` 并发出一次 `task_sync_notice`；
   - `select_bindings` 不再选中该绑定，`*current = map.clone()` 将其从内存 `self.bindings` 中移出。
3. 与此同时，rebase 改写 `.trellis` 文件触发 watcher（`task_sync/watch.rs:245-263`）：
   - `watch.rs:245` 先从 `self.bindings` 读到了旧快照，进入上传分支；
   - `watch.rs:261` 调用 `upload_dirty`（`task_sync/initial_sync.rs:539-544`）；
   - `upload_dirty` 直接执行 `let binding = self.binding(task_space_id).await?;`，此时 `self.bindings` 中已无该条目，返回 `AgentError::new(code::BINDING_UNKNOWN, "任务空间尚未关联到本地仓库")`；
   - `watch.rs:262` 调用 `report_error`（`task_sync/bindings.rs:673-701`），因 `BINDING_UNKNOWN` 不在 `is_branch_guard_error` 过滤范围内，直接向前端发射 `task_sync_error` 模态事件（且因 `self.bindings` 中无记录，事件缺少项目/分支名，弹窗只能显示裸 UUID）。

同理，在以下后台并发路径中也存在同一类竞态窗口：
- `finish_binding_sync`（`task_sync/bindings.rs:235`）中的延迟 `upload_dirty`；
- `watch_loop`（`task_sync/watch.rs:255`）中的 `cleanup_missing_ownership_inbox`；
- `pull_and_report` / `pull_and_report_for_event`（`task_sync/bindings.rs:636, 642, 668`）在执行中途遇到绑定被解绑、停用或分支守卫移出。

## 2. 修复方案

### 2.1 `upload_dirty` 对齐 `pull_task_space_tracking` 跳过非活跃绑定

位置：`packages/desktop/src-tauri/src/agent/task_sync/initial_sync.rs`

将 `upload_dirty` 开头的 `let binding = self.binding(task_space_id).await?;` 改为与 `pull_task_space_tracking`（`pull.rs:376-385`）一致的跳过语义：

```rust
let binding = match self.binding(task_space_id).await {
    Ok(binding) => binding,
    Err(error) if error.code == code::BINDING_UNKNOWN => {
        return Ok(json!({
            "skipped": true,
            "reason": "BINDING_INACTIVE",
        }));
    }
    Err(error) => return Err(error),
};
```

影响范围：`upload_dirty` 为 `pub(super)`，仅由后台 `watch.rs` 与 `bindings.rs::finish_binding_sync` 调用，不影响任何显式 Tauri 命令。

### 2.2 `report_error` 过滤后台非活跃绑定的本地 `BINDING_UNKNOWN`

位置：`packages/desktop/src-tauri/src/agent/task_sync/bindings.rs`

在 `report_error` 中（写 `WARN` 日志之后、`emit(task_sync_error_event)` 之前），增加对本地 `BINDING_UNKNOWN` 的收敛判断：

- 若 `error.code == code::BINDING_UNKNOWN && error.server_code.is_none()`：
  - 若 `binding`（即 `self.bindings.lock().await.get(task_space_id)`）为 `None` 或 `detach_pending == true`，**直接 return，不发射 `task_sync_error`**；
  - 否则再检查磁盘配置（`self.store.read_config(false)`）：若目标 `task_space_id` 在磁盘上已无 `approved && !detach_pending` 绑定，或其 `last_error_code` 属于 `is_branch_guard_code`，**同样直接 return，不发射 `task_sync_error`**。
- 其余情况保持不变：
  - `error.server_code.is_some()`（服务端返回的 `BINDING_UNKNOWN`）继续发射 `task_sync_error`；
  - 内存与磁盘上均处于正常激活态的 `BINDING_UNKNOWN`（例如 `local_metadata_groups` 重试耗尽）继续发射 `task_sync_error`。

## 3. 兼容性与风险评估

- **零外部契约变更**：不改动 HTTP 协议、Tauri 命令签名、前端组件或本地配置文件 schema。
- **不吞掉真实错误**：通过区分 `error.server_code.is_none()` 与内存/磁盘激活态，确保服务端拒绝和活跃绑定的内部异常仍会弹窗提示。
- **回滚简单**：仅涉及 `initial_sync.rs`、`bindings.rs` 两处小范围改动，可直接 `git revert`。

## 4. 验证与回归测试

在 `packages/desktop/src-tauri/src/agent/task_sync/tests/bindings_watch.rs` 新增回归测试：
1. `upload_dirty_skips_inactive_binding_without_error`：绑定因 detached HEAD / 分支守卫被移出活跃集后，调用 `upload_dirty` 返回 `skipped: true, reason: "BINDING_INACTIVE"` 且不产生 `task_sync_error`。
2. `report_error_suppresses_local_binding_unknown_when_inactive_or_paused`：
   - 绑定已从 `self.bindings` 移出（如分支守卫暂停或解绑）时，本地 `BINDING_UNKNOWN` 不发射 `task_sync_error`；
   - 服务端 `BINDING_UNKNOWN`（`server_code = Some("BINDING_UNKNOWN")`）仍发射 `task_sync_error`；
   - 绑定仍活跃且未暂停时，本地 `BINDING_UNKNOWN`（如 epoch 耗尽）仍发射 `task_sync_error`。

执行验证命令：
```powershell
cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml task_sync
```
