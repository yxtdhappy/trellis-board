# Technical Design: 修复 pull 同步期间 ownership 校验失效竞态报错

## 1. 现状与根因剖析

涉及文件：
- `packages/desktop/src-tauri/src/agent/task_sync/ownership.rs`
- `packages/desktop/src-tauri/src/agent/task_sync/pull.rs`
- `packages/desktop/src-tauri/src/agent/task_sync/watch.rs`
- `packages/desktop/src-tauri/src/agent/task_sync/bindings.rs`

当前错误链路：
1. `pull_task_space_tracking` / `pull_task_space_for_event` 持有 `task_space_sync_lock(task_space_id)`，调用 `local_sync_state` -> `local_metadata_groups(binding)`。
2. `local_metadata_groups` 读取 `projection_epoch`，调用 `refresh_ownership_index_binding_with_scan(binding, projection_epoch, true)`。
3. 在 `refresh_ownership_index_binding_with_scan` 内部，执行 Git 状态检查与文件扫描期间：
   - `watch.rs:265`（任务文件变更分支释放 `task_space_sync_lock` 后）或 `watch.rs:309`（Git watcher 不持 `task_space_sync_lock`）可能调用 `invalidate_ownership_projection(&task_space_id)`，推进 local epoch；
   - `bindings.rs:94` / `bindings.rs:329` 可能因其他绑定变动推进 global `ownership_projection_epoch`。
4. `refresh_ownership_index_binding_with_scan` 在 692-697 行校验 `projection_epoch_matches` 失败，返回 `protocol::err(code::BINDING_UNKNOWN, "ownership 校验已失效")`；`local_metadata_groups` 在 261-266 行二次校验失败也会返回 `protocol::err(code::BINDING_UNKNOWN, "本地任务文件索引已失效")`。
5. 两个错误都复用 `code::BINDING_UNKNOWN`，与 `assert_binding_active` 的真正绑定停用错误混在一起；`local_metadata_groups` 直接 `?` 上抛到 `pull_and_report` / `pull_and_report_for_event` 的 `report_error`，最终触发 `task_sync_error` 系统通知。

## 2. 方案设计

### 2.1 明确区分 epoch 失效与绑定失效

- 在 `ownership.rs` 中提供一个内部辅助判断或明确区分错误语义（不改变外部协议字段，保持 `AgentError` 结构不变）：
  - `ownership.rs` 的 `refresh_ownership_index_binding_with_scan` 仍保持严格的乐观锁保护：epoch 不匹配时绝不写入 `ownership_index` 和 `ownership_projection_cache`。
  - 使用内部结果枚举或独立内部辅助方法（例如 `refresh_ownership_index_binding_for_epoch` 返回 `Ok(RefreshOutcome::Updated(..))` / `Ok(RefreshOutcome::EpochStale)`，或使用清晰的内部错误标记/枚举），避免靠匹配中文报错字符串判断是否为 epoch 失效，同时让既有 `refresh_ownership_index_binding_with_scan` 对外行为（如需保留）和 `validate_ownership_binding` 对 `BINDING_UNKNOWN` 的现有行为继续成立。
  - 更简洁的做法：新增私有枚举或 helper（如 `is_projection_epoch_stale` 或内部返回 `OwnershipRefreshOutcome`），让：
    - `refresh_ownership_index_binding_with_scan` 在 `EpochStale` 时仍可按需返回原错误（保持既有直接调用方兼容）；
    - `local_metadata_groups` 直接使用可区分 `EpochStale` 的内部刷新结果，或在重试前检查当前 binding 在 `self.bindings` 中身份未变且 `assert_binding_active` 仍通过。

### 2.2 `local_metadata_groups` 有界重试

在 `packages/desktop/src-tauri/src/agent/task_sync/pull.rs` 的 `local_metadata_groups` 中：
- 设定固定重试上限，例如 `const LOCAL_METADATA_EPOCH_MAX_ATTEMPTS: usize = 4;`（首次 + 最多 3 次重试）。
- 每次循环：
  1. 读取当前 `projection_epoch = self.projection_epoch(&binding.task_space_id).await`。
  2. 调用内部刷新逻辑（`force_file_scan = true`）：
     - 若返回真正的错误（例如 `assert_binding_active` 失败、I/O 错误、非 UTF-8 文件错误、超限等），立即返回 `Err`，不重试。
     - 若返回 `EpochStale`（扫描期间 epoch 变化），检查当前内存中 `self.bindings` 里的绑定是否仍与传入 `binding` 身份一致（`local_id`、`repo_path`、`branch_name`、`baseline_branch`、`!detach_pending`），若已变更或不存在则立即返回 `BINDING_UNKNOWN`；若仍有效且未达上限，则记录一次 `logging::warn`（便于排障观测）并继续下一轮循环重新获取 `projection_epoch`。
  3. 刷新成功后，在读取 `self.ownership_index` 前复核 `projection_epoch_matches`：若恰好在锁切换瞬间再次失效，同样进入上述 `EpochStale` 重试分支。
  4. 若达到重试上限仍持续失效，返回明确错误（不再无限循环）。

### 2.3 `watch.rs` 临界区收口

在 `packages/desktop/src-tauri/src/agent/task_sync/watch.rs` 第 252-268 行：
- 当前结构是：
  ```rust
  if let Some(binding) = binding {
      let serial = sync.task_space_sync_lock(&task_space_id).await;
      let _serial = serial.lock().await;
      ... // cleanup + upload_dirty
  }
  sync.invalidate_ownership_projection(&task_space_id).await;
  ```
- 当 `binding` 存在时，将 `sync.invalidate_ownership_projection(&task_space_id).await` 移入持有 `_serial` 的块内执行（`binding` 不存在时仍在块外执行失效），避免刚释放 `task_space_sync_lock` 就把紧接着拿到锁的 pull 打断。
- Git watcher 分支（309 行）保持非阻塞，不拿 `task_space_sync_lock`，由 `local_metadata_groups` 的有界重试吸收并发 Git 失效，零死锁风险。

### 2.4 `bindings.rs` 评估

- `set_bindings` / `prepare_bindings` 在绑定全集变化时推进 `ownership_projection_epoch` 是 spec 明确规定的约束（`desktop-agent-runtime.md` 第 102 行）。
- 保留该 global epoch 语义不变；由 `local_metadata_groups` 的有界重试自动吸收“其他无关绑定变更推进 global epoch”带来的偶发竞态，既不违背 spec 又不误报用户错误。

## 3. 兼容性与风险

- **无协议/落盘格式变更**：`ownership-index.json` schema 仍为 `3`，无外部 API 改动。
- **并发与锁安全**：
  - `local_metadata_groups` 重试在 `task_space_sync_lock` 内进行，`invalidate_ownership_projection` 只获取 `ownership_projection_cache` 和 `ownership_projection_local_epoch`，不获取 `task_space_sync_lock` 或 `ownership_refresh_lock`，不存在锁顺序反转或死锁风险。
- **可测试性**：
  - 可在 `TaskSync` 测试中通过受控触发（或测试钩子 / 并发任务）确定性复现「扫描窗口内 local epoch 失效」「全局 epoch 失效」「binding 停用不重试」「超过重试上限有界失败」四种场景，不依赖脆弱的 `sleep` 碰运气。
