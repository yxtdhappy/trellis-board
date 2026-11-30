# 修复 pull 同步期间 ownership 校验失效竞态报错

## Goal

消除桌面端在执行 pull 同步扫描本地任务索引期间，因并发的 Git/文件 watcher 失效或无关绑定集合刷新推进 `projection_epoch`，而向用户误报「任务同步失败：<项目> (<分支>) : ownership 校验已失效」系统通知的问题。

## Background & Problem

1. `pull_task_space*` → `local_sync_state` → `local_metadata_groups` 会先获取当前的 `projection_epoch`，再调用 `refresh_ownership_index_binding_with_scan(binding, projection_epoch, true)` 扫描本地 `.trellis/tasks` 与 Git 状态。
2. 扫描完成后、回写缓存前，如果 `projection_epoch_matches` 不再匹配，会返回 `BINDING_UNKNOWN: "ownership 校验已失效"`（`local_metadata_groups` 二次校验失败则返回 `"本地任务文件索引已失效"`）。
3. 以下两类正常并发事件会在 pull 扫描窗口内推进 `projection_epoch`：
   - **局部 epoch 变更**：`watch.rs` 的任务文件 watcher 在释放 `task_space_sync_lock` 后才调用 `invalidate_ownership_projection`，且 Git watcher 不持该锁（常态 event pull 时 `syncing_task_spaces` 为空，不会跳过），本地任意 git 操作（如 commit/fetch/index 刷新）或文件事件都会并发推进该 taskSpace 的 local epoch。
   - **全局 epoch 变更**：`bindings.rs` 的 `set_bindings` / `prepare_bindings` 在任意绑定集合发生变化时都会推进全局 `ownership_projection_epoch`，即使当前正在 pull 的任务空间本身并未变更。
4. `pull` 链路未对这类乐观锁 epoch 失效做重试，直接将错误冒泡到 `report_error` 并发射 `task_sync_error`，导致用户频繁收到误导性的「任务同步失败：ownership 校验已失效」系统通知。

## Requirements

1. **区分「epoch 乐观锁失效」与「绑定真正失效」**：
   - 当 pull 路径的 `local_metadata_groups` 遇到 `projection_epoch` 失效时，不得直接当作同步失败上报用户；应先核实当前 binding 是否仍然有效（approved、未 `detach_pending`、且仍属于当前运行集合中的同一绑定身份）。
   - 若绑定确实已停用、解绑或被替换，保持原有失败关闭语义并中止 pull，不得重试。
2. **pull 路径有界自动重试**：
   - 绑定仍有效且仅因 `projection_epoch` 在扫描期间变化而失效时，`local_metadata_groups` 应重新获取最新的 `projection_epoch` 并自动重试刷新索引，重试次数有明确上限（避免极端持续写入下死循环）。
   - 重试成功后正常继续 pull，不发射 `task_sync_error` 控制事件，不触发系统错误通知。
3. **减少不必要的并发失效竞态**：
   - `watch.rs` 处理任务文件变更时，应在持有 `task_space_sync_lock` 的临界区内完成 `invalidate_ownership_projection`（与同一次 cleanup/upload 保持同一串行边界），避免释放锁瞬间打断紧随其后的 pull。
   - 不得为了规避竞态而在 Git watcher 主循环中阻塞等待单仓库 `task_space_sync_lock`（避免拖慢或阻塞其他仓库事件分发）。
4. **保持既有乐观锁与缓存一致性约束**：
   - `refresh_ownership_index_binding_with_scan` 与 `cache_ownership_projection` 回写前必须继续校验 `projection_epoch`，不得把过期扫描结果写回 `ownership_index` 或 `ownership_projection_cache`。
   - `ownership_projection`（ProjectRail 展示投影）与 `validate_ownership_binding` 的既有缓存隔离和回退语义保持不变。
5. **非目标（Out of Scope）**：
   - 不改动服务端 API、事件协议或前端弹窗交互逻辑。
   - 不放宽分支守卫（`assert_binding_branch`）或上传/pull 安全门禁。

## Acceptance Criteria

- [ ] 模拟 pull 扫描本地任务索引期间，同任务空间并发触发 `invalidate_ownership_projection`（如 Git/文件 watcher 场景），`local_metadata_groups` / pull 自动重试并成功返回最新快照，不产生 `task_sync_error` 事件与「ownership 校验已失效」报错。
- [ ] 模拟 pull 扫描期间其他绑定变化推进全局 `ownership_projection_epoch`（当前 binding 仍有效），`local_metadata_groups` / pull 自动重试并成功完成，不产生 `task_sync_error` 事件。
- [ ] 模拟 pull 扫描期间当前 binding 真正被停用/解绑（`assert_binding_active` 失败或绑定被移除/替换），不进行无意义重试，仍按失败关闭中止。
- [ ] 模拟持续高频失效超过重试上限时，有界退出并产生明确错误，不出现无限循环或死锁。
- [ ] 既有 `ownership_projection`、`pull_and_startup`、`bindings_watch` 等桌面端 Rust 测试全部通过，且新增针对上述竞态与边界的自动化单元测试。
