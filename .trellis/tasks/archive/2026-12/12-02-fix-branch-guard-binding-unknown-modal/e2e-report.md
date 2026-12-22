# E2E / 实机验收报告：12-02-fix-branch-guard-binding-unknown-modal

## 1. 测试拓扑与构建信息

| 项目 | 值 |
| --- | --- |
| 基线 HEAD | `c2f1a02bb9371d454e090e7cc0d87bfe3f4ae839` + 工作区修复改动 |
| 隔离数据与构建根目录 | `C:\projects\_trellis-board-e2e\12-02-fix-branch-guard-binding-unknown-modal\`（验收后已全部删除） |
| 真实服务端 | `node packages/server/index.js`（`TRELLIS_BOARD_MODE=team`，端口 `4461`，PID `14312`，`serverStartedAt: 2026-12-03T01:55:35.001Z`，`version: 0.5.27`） |
| 真实客户端 | 自构建 `trellis-board-client.exe`（`cargo build --features tauri/custom-protocol`，WebView2 CDP 端口 `9341`） |
| 测试仓库与工作树 | bare 远端 `origin.git` + 主工作区 `repo` + worktree `repo-wt`（分支 `feature/ladyfish`，显示名 `mdp-backend-web`） |

---

## 2. L1 自动测试

| 套件 | 命令 | 结果 | 说明 |
| --- | --- | --- | --- |
| Rust `task_sync` | `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml task_sync` | **176 passed, 0 failed** | 含新增回归测试 `upload_dirty_skips_inactive_binding_without_error`、`report_error_suppresses_local_binding_unknown_when_inactive_or_paused` |
| Rust `bindings_watch` | `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml bindings_watch` | **21 passed, 0 failed** | 分支守卫、watcher 与 `report_error` 收敛全绿 |
| Rust 编译检查 | `cargo check --manifest-path packages/desktop/src-tauri/Cargo.toml --all-targets` | **通过** | 0 errors，无新增 warning |
| Node 全量测试 | `yarn test` | 882 passed, **3 failed**（26 skipped） | 3 项失败均为基线既有问题，与本次 Rust 修复无关：`packages/server/test/plugin-boundary.test.js`（缺少 `plugins/witops-core/links.js`）与 `scripts/test/trellis-kit.test.js`（2 项 `.trellis/scripts/{task,common/task_store}.py` overlay 差异） |

---

## 3. L3 真实客户端 + 真实服务端实机验收（WebView2 CDP）

| 验收项 | 实机步骤 | 证据 1（UI / Tauri IPC） | 证据 2（服务端 / 客户端日志） | 结论 |
| --- | --- | --- | --- | --- |
| 初始接入与基线上传 | `trellis-agent` 登录并接入 `repo-wt`（`feature/ladyfish`），客户端自动登录进 Board 并修改 `.trellis/tasks/12-02-e2e-demo/prd.md` | `list_local_associations` 返回 `liveSyncStatus: "ready"`、`lastErrorCode: null`、`live_control_pending: null` | `/api/team/status` 任务空间 `revision` 从 `1` 升至 `2`；`desktop.log` 记录 `后台同步启动完成` | **通过** |
| AC1：分支守卫 `DETACHED_HEAD` + 并发文件修改（含跨 15s 心跳移出内存绑定后再次写入） | `git checkout --detach HEAD` 并连续改写 `prd.md`；等待 17s 跨 15s 心跳后再改写 `prd.md` | CDP 监听 `task-sync-notice` 仅收到 1 条 `errorCode: "DETACHED_HEAD"`；`live-control-changed` 收到 0 条；`live_control_pending === null`；Board DOM `hasBindingUnknownModal === false`；`list_local_associations` 显示 `lastErrorCode: "DETACHED_HEAD"` | `desktop.log` 仅记录 `DETACHED_HEAD` 提示，全程无 `BINDING_UNKNOWN` 错误或模态控制事件 | **通过** |
| AC3（反向守卫 3）：显式命令对未关联任务空间仍报错 | 通过 Board WebView2 CDP 调用 `sync_deferred_tasks({ taskSpaceId: "00000000-0000-0000-0000-000000000000" })` | Tauri IPC 拒绝返回 `{"ok":false,"error":"任务空间尚未关联到本地仓库"}` | 对应 `code::BINDING_UNKNOWN` 文案 | **通过** |
| 分支恢复与后续同步 | `git checkout feature/ladyfish` 后再次修改 `prd.md` | `list_local_associations` 恢复 `liveSyncStatus: "ready"`、`lastErrorCode: null` | `/api/team/status` 任务空间 `revision` 从 `2` 升至 `3` | **通过** |

### 未直接在 L3 实机触发、由 L1 覆盖的边界

- **AC2（解绑/停用竞态中 `detach_pending` 并发）、反向守卫 1（服务端显式返回 `server_code = "BINDING_UNKNOWN"`）、反向守卫 2（活跃且未暂停绑定内部 epoch 耗尽）**：已由 Rust 单元测试 `report_error_suppresses_local_binding_unknown_when_inactive_or_paused`（`bindings_watch` 21/21 通过）直接覆盖。
- **环境说明**：实机验收未出现工具超时或截图故障；WebView2 调试使用独立 `WEBVIEW2_USER_DATA_FOLDER` 与 `tauri/custom-protocol` 特性以匹配真实打包加载路径。

---

## 4. 清理结果

- 已终止 `trellis-board-client.exe` 与隔离服务端进程，端口 `4461`、`9341` 均已释放。
- 已删除临时目录 `C:\projects\_trellis-board-e2e\12-02-fix-branch-guard-binding-unknown-modal`（含 `server-data`、`clients`、`target`、`origin.git`、`repo`、`repo-wt`）。
- 源码工作树无临时探测文件残留。
