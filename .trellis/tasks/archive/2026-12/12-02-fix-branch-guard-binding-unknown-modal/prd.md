# 修复分支守卫暂停绑定时并发同步误报 BINDING_UNKNOWN 弹窗

## 背景与问题

2026-12-02 在 `mdp-backend-web` 的 `feature/ladyfish` worktree 执行 `git rebase` 期间，客户端同时触发了：
1. `mdp-backend-web` 处于 `detached HEAD` 的分支守卫提示（预期行为）；
2. 模态错误对话框「任务同步失败：任务空间尚未关联到本地仓库（错误码 `BINDING_UNKNOWN`，任务空间显示裸 UUID）」（异常行为）。

按既定契约（`.trellis/spec/backend/desktop-agent-runtime.md`），分支守卫错误（`DETACHED_HEAD`、`BRANCH_MISMATCH` 等）属于持续状态，只应在进入暂停边沿发一次非阻塞 `task_sync_notice`，不得触发 `task_sync_error` 模态弹窗；同时，绑定被解绑或停用时，后台并发中的同步任务也不应误弹模态错误框。

## 目标

消除桌面端后台自动同步路径在以下竞态窗口内误发 `BINDING_UNKNOWN` 模态弹窗的问题：
1. 仓库临时进入 `detached HEAD`（如 `git rebase`）或切换非绑定分支，分支守卫将绑定从内存活跃同步集合移出，与 watcher / 延迟上传 / 事件拉取并发；
2. 本地绑定被解绑（含 worktree 自动解绑）或停用，与正在进行的后台同步并发。

## 需求与约束

1. **后台自动上传遇到非活跃绑定时优雅跳过**：
   - watcher 触发的本地变更上传及启动/绑定更新后的延迟补传，若目标任务空间已不在内存活跃绑定集合中（返回本地 `BINDING_UNKNOWN`），应与事件拉取路径保持一致，静默跳过本次上传，不作为同步错误上报。
2. **后台错误上报收敛本地非活跃 `BINDING_UNKNOWN`**：
   - 后台自动同步通道在将错误上报为模态控制事件（`task_sync_error`）前，若错误为本地产生的 `BINDING_UNKNOWN`（非服务端返回的 `server_code`），且目标任务空间当前已不在活跃同步集合中、已停用/正在解绑或正处于分支守卫暂停状态，应仅记录日志而不发射 `task_sync_error` 模态事件。
3. **保留真实异常与显式命令契约**：
   - 服务端明确返回的 `BINDING_UNKNOWN`（携带 `server_code`）仍按原有逻辑上报 `task_sync_error`。
   - 目标绑定仍处于活跃同步状态、非分支守卫暂停时发生的 `BINDING_UNKNOWN`（例如 `ownership` epoch 重试耗尽）仍按原有逻辑上报 `task_sync_error`，不掩盖真实异常。
   - 用户显式触发的同步/操作命令（如手动同步目录、补传暂缓任务、认领执行任务、查询归属、冲突决策等）在绑定不存在时仍直接返回 `BINDING_UNKNOWN` 错误。
   - 分支守卫（`DETACHED_HEAD` / `BRANCH_MISMATCH` 等）的边沿轻提示（`task_sync_notice`）及恢复后重提醒行为保持不变。
4. **范围限制**：
   - 仅限桌面端 Rust Agent `task_sync` 模块及其单元测试与必要 spec 文档更新；不修改服务端接口、前端 UI 或本地持久化文件格式。

## 验收标准

- [ ] 复现场景 1（分支守卫暂停竞态）：仓库切到 `detached HEAD` 或非绑定分支被移出活跃绑定后，后台 `upload_dirty` 静默跳过（返回 `skipped: true, reason: "BINDING_INACTIVE"`），不产生 `task_sync_error` 模态事件，仅保留分支守卫的 1 次 `task_sync_notice`。
- [ ] 复现场景 2（解绑/停用竞态）：绑定已停用或标记 `detach_pending` 时，后台同步路径收到本地 `BINDING_UNKNOWN` 不发射 `task_sync_error` 模态事件。
- [ ] 反向守卫 1：服务端返回携带 `server_code = "BINDING_UNKNOWN"` 的错误时，仍正常发射 `task_sync_error` 模态事件。
- [ ] 反向守卫 2：绑定仍处于活跃且非分支守卫暂停状态时，内部抛出的 `BINDING_UNKNOWN`（如 epoch 耗尽）仍正常发射 `task_sync_error` 模态事件。
- [ ] 反向守卫 3：显式命令（如 `sync_task_directories` / `sync_deferred_tasks`）对未关联任务空间仍返回 `Err(BINDING_UNKNOWN)`。
- [ ] `packages/desktop/src-tauri` 相关 `cargo test` 全部通过；无 API 变更，API E2E 不适用（not applicable：纯桌面端 Rust Agent 内部同步状态机修复，无 HTTP 接口改动）。
