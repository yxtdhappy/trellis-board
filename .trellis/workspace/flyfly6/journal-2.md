# Journal - flyfly6 (Part 2)

> Continuation from `journal-1.md` (archived at ~2000 lines)
> Started: 2026-11-27

---



## Session 64: 修复公司开发规范弹窗 Select 回显与检查变更模块路径
<!-- trellis-session: v=2 fp=2dc6200468ac4a50 -->

**Date**: 2026-11-27
**Task**: 修复公司开发规范弹窗 Select 回显与检查变更模块路径
**Package**: server
**Branch**: `main`

### Summary

修复公司开发规范及接入弹窗的 Select 回显、错误文案换行与变更预览文件计数，修复 trellis-kit apply.mjs 针对 bin/trellis.js 入口定位 dist/utils 失败的问题，并完成 L1 自动测试与 L3 WebView2 CDP 实机验收。

### Git Commits

| Hash | Message |
|------|---------|
| `ee7491c` | fix(company-spec): 修复规范弹窗 Select 回显与检查变更模块路径 |

### Status

[OK] **Completed**


## Session 65: Worktree 分支标识与服务端差异化归档同步
<!-- trellis-session: v=2 fp=f9dd41426b59cf7f -->

**Date**: 2026-11-27
**Task**: Worktree 分支标识与服务端差异化归档同步
**Package**: server
**Branch**: `main`

### Summary

实现客户端 worktree 分支显式打标与存量自愈、服务端 Schema v19 持久化与 archive-git-sync 差异化跳过、worktree 控制面 sync_task 自动归档收敛、删除解绑自动弃用与同名重建恢复、Web 管理端展示适配；完成 L1 全量单测（Node 808 + Rust 457）及 L2+L3 真实 Tauri 客户端 WebView2 CDP 实机 E2E 验收。

### Git Commits

| Hash | Message |
|------|---------|
| `13dae1f` | feat(worktree): 支持 worktree 分支标识、差异化归档同步与自动弃用恢复 |

### Status

[OK] **Completed**


## Session 66: 服务端统一托管客户端更新源并移除构建期更新地址
<!-- trellis-session: v=2 fp=20d0dddbed6ec8b0 -->

**Date**: 2026-11-30
**Task**: 服务端统一托管客户端更新源并移除构建期更新地址
**Package**: server
**Branch**: `main`

### Summary

移除构建期 TRELLIS_UPDATE_SERVER，客户端统一走所连 Team 服务端 /client-updates；服务端新增 schema v20 与仅系统管理员可见的「客户端更新」页面热配置，支持本地目录与在线源（如 MinIO OSS）透明流式代理；并在 MinIO comm-fat 桶配置 weint-spec-board/ 匿名只读前缀。

### Git Commits

| Hash | Message |
|------|---------|
| `8c24c76d` | feat(updates): 服务端支持管理员页面热配置客户端更新源并移除构建期更新地址 |

### Status

[OK] **Completed**


## Session 67: 修复 Windows 绿色便携版系统通知并统一客户端通知实现
<!-- trellis-session: v=2 fp=da24729597eb2590 -->

**Date**: 2026-11-30
**Task**: 修复 Windows 绿色便携版系统通知并统一客户端通知实现
**Package**: server
**Branch**: `main`

### Summary

启动时通过原生 Win32 Registry API 先读后写自动注册 HKCU AppUserModelId（值一致时跳过写入），并将 notify_handoff_terminal 统一迁移至 tauri-plugin-notification，移除旧的 PowerShell ToastText02 绕行代码。

### Git Commits

| Hash | Message |
|------|---------|
| `400fb86b` | fix(desktop): 启动时自动注册 Windows AUMID 并统一客户端系统通知 |

### Status

[OK] **Completed**


## Session 68: 修复 pull 同步期间 ownership 校验失效竞态报错
<!-- trellis-session: v=2 fp=e74ac8b6906c5e2c -->

**Date**: 2026-11-30
**Task**: 修复 pull 同步期间 ownership 校验失效竞态报错
**Package**: server
**Branch**: `feature/rusalka`

### Summary

在 ownership.rs 区分 EpochStale 与绑定失效，在 pull.rs local_metadata_groups 实现有界重试（最多 4 次）与绑定活性/身份校验，收口 watch.rs 任务文件变更的 invalidate_ownership_projection 临界区，补充 4 项确定性单测并更新 desktop-agent-runtime spec。

### Git Commits

| Hash | Message |
|------|---------|
| `132f0a1` | fix(desktop): retry pull metadata scan on concurrent projection epoch change |

### Status

[OK] **Completed**


## Session 69: 延长服务端会话过期时间至 7 天并支持滑动续期
<!-- trellis-session: v=2 fp=eb66de74da1e7a7d -->

**Date**: 2026-12-02
**Task**: 延长服务端会话过期时间至 7 天并支持滑动续期
**Package**: server
**Branch**: `main`

### Summary

将默认 sessionTtlMs 从 12 小时延长至 7 天并支持 TRELLIS_BOARD_SESSION_TTL_HOURS 环境变量配置；在 readSession 中增加按 5 分钟节流的滑动续期，并接入 HTTP readActor 与 SSE 鉴权；补齐单元测试与本地 API E2E 验证。

### Git Commits

| Hash | Message |
|------|---------|
| `f711d63` | feat(auth): 延长默认会话有效期至 7 天并支持滑动续期 |

### Status

[OK] **Completed**


## Session 70: 允许 worktree 规划阶段空分支任务触发自动接入与展示
<!-- trellis-session: v=2 fp=58d91d3263ea0f02 -->

**Date**: 2026-12-02
**Task**: 允许 worktree 规划阶段空分支任务触发自动接入与展示
**Package**: server
**Branch**: `main`

### Summary

修复 desktop agent worktree 候选匹配与活跃计数过滤 branch: null 任务的问题，补充单测并归档 12-02-worktree-planning-task-attach

### Git Commits

| Hash | Message |
|------|---------|
| `f0dd558b` | fix(desktop): 允许 worktree 规划阶段空分支任务触发自动接入与展示 |

### Status

[OK] **Completed**


## Session 71: 修复分支守卫暂停或解绑竞态下 BINDING_UNKNOWN 误报弹窗
<!-- trellis-session: v=2 fp=34c7b2e7a36d6223 -->

**Date**: 2026-12-03
**Task**: 修复分支守卫暂停或解绑竞态下 BINDING_UNKNOWN 误报弹窗
**Package**: desktop
**Branch**: `main`

### Summary

对齐 upload_dirty 跳过非活跃绑定并在 report_error/report_binding_error 收敛本地非活跃 BINDING_UNKNOWN 模态事件，完成 L1 单测与 L3 实机 CDP 验收

### Main Changes

- initial_sync.rs: upload_dirty 遇到本地 BINDING_UNKNOWN 返回 skipped/BINDING_INACTIVE
- bindings.rs: report_error 与 report_binding_error 抑制非活跃或分支守卫暂停绑定的本地 BINDING_UNKNOWN 弹窗
- bindings_watch.rs & desktop-agent-runtime.md: 补充回归单测与运行契约

### Git Commits

| Hash | Message |
|------|---------|
| `f78a5da` | fix(desktop): 抑制分支守卫暂停或解绑竞态下的 BINDING_UNKNOWN 误报弹窗 |

### Testing

- [OK] cargo test task_sync: 176 passed; L3 真实客户端与服务端 CDP 验收通过

### Status

[OK] **Completed**


## Session 72: 修复 Windows CI workflow 测试失败
<!-- trellis-session: v=2 fp=e0b33d95f7665847 -->

**Date**: 2026-12-03
**Task**: 修复 Windows CI workflow 测试失败
**Package**: server
**Branch**: `main`

### Summary

修复 Windows CI (run 47016660076) 中 plugin-boundary 硬编码路径、task-uid 硬编码日期以及 trellis-kit overlay 未同步 task.py/task_store.py 导致的 7 个测试失败。

### Git Commits

| Hash | Message |
|------|---------|
| `ced1ed0` | fix(test): 修复 Windows CI 路径/日期硬编码并同步 trellis-kit overlay |

### Status

[OK] **Completed**


## Session 73: 修复受控任务改派负责人后搜索被过滤
<!-- trellis-session: v=2 fp=b3ac2d4933c24d1b -->

**Date**: 2026-12-03
**Task**: 修复受控任务改派负责人后搜索被过滤
**Package**: server
**Branch**: `main`

### Summary

修复控制面覆盖任务负责人/标题后 sync_task_index.search_text 未重算、pendingTasks 漏写入负责人及存量索引行查询兜底问题，补充单测与 HTTP E2E 验证

### Git Commits

| Hash | Message |
|------|---------|
| `76342025` | fix(server): 修复受控任务改派负责人后搜索被过滤的问题 |

### Status

[OK] **Completed**


## Session 74: 修复接入时本机配置未脱管
<!-- trellis-session: v=2 fp=10393cf0d60dbb69 -->

**Date**: 2026-12-03
**Task**: 修复接入时本机配置未脱管
**Package**: server
**Branch**: `main`

### Summary

接入时按受管忽略规则取消 Git 跟踪并保留本地文件，保护暂存内容，兼容中文空格路径与初始化推送。独立检查及接入/Git回归通过。

### Git Commits

| Hash | Message |
|------|---------|
| `0241257` | fix(desktop): 接入时取消跟踪受管本机配置 |

### Status

[OK] **Completed**


## Session 75: 修复桌面插件凭据重启丢失
<!-- trellis-session: v=2 fp=79004387b86489c7 -->

**Date**: 2026-12-04
**Task**: 修复桌面插件凭据重启丢失
**Package**: desktop
**Branch**: `main`

### Summary

补齐桌面共享 secrets 的 DPAPI 原子持久化与私有管道读写，统一配置引用与运行时读取，保护迁移及失败数据；Rust 12/12、Node 定向与独立检查通过，真实宿主 API E2E 覆盖保存、修改、重启读取、清除后重启。完整 EXE UI、安装升级及真实 WitOps 登录未验证，未推送或发布。

### Git Commits

| Hash | Message |
|------|---------|
| `111fef24` | fix(desktop): 修复客户端重启后插件账号密码丢失 |

### Status

[OK] **Completed**

### Next Steps

- 构建新版客户端后现场验证真实 WitOps 登录与完整退出重启。


## Session 76: 项目与分支任务统计徽标及显示偏好
<!-- trellis-session: v=2 fp=f21d60c478f61a8b -->

**Date**: 2026-12-04
**Task**: 项目与分支任务统计徽标及显示偏好
**Package**: web
**Branch**: `main`

### Summary

完成项目和分支未归档任务计数、零值隐藏、长名称完整提示、图标避让及默认开启的本机显示开关；按用户要求 inline 实施与验证，已提交并归档。

### Main Changes

- 服务端批量聚合授权项目/分支任务数，复用基线副本规则，不受列表分页或筛选影响。
- 项目栏首行名称和数字、次行状态和操作按钮；偏好设置统一开关，桌面和本机桥持久化并兼容旧配置。
- 排查强制清理被执行策略拦截，以普通删除完成临时数据清理；用户级 Codex 审批配置按授权独立调整，未纳入仓库提交。

### Git Commits

| Hash | Message |
|------|---------|
| `bbc5869` | feat: 展示项目与分支任务统计并支持显示开关 |

### Testing

- [OK] yarn test：906 passed，26 skipped，0 failed；定向 server/web 33 passed。
- [OK] TypeScript、Web lint、Web/desktop-ui 构建、Rust appearance 测试及 desktop/headless 编译通过。
- [OK] 本机 API E2E、真实 Tauri/WebView2、Tabbit、四档字号与移动侧栏、偏好进程重启恢复验证通过。

### Status

[OK] **Completed**


## Session 77: 抑制新建任务的归属确认弹窗
<!-- trellis-session: v=2 fp=d954c847491bbb65 -->

**Date**: 2026-12-11
**Task**: 抑制新建任务的归属确认弹窗
**Package**: desktop
**Branch**: `main`

### Summary

服务端无 claim 的 planning 新任务不再发射 task_ownership_review 实时事件；门禁、cursor 与页面「待归属任务」提示不变，task.py start 补写 branch 后提示消除。

### Main Changes

- ownership_inbox.rs: OwnershipReview 增加 silent 标记，claims 为空且任务非 in_progress 时只保留门禁/cursor/收件箱，不发射 task_ownership_review
- 新增用例：planning 不发射事件但仍 pending；冲突 claims 仍发射一次
- spec task-ownership-and-conflict-idempotency.md §3/§4/§6 同步

### Git Commits

| Hash | Message |
|------|---------|
| `a917ddc50922b65035e3f4117a8d5e8d26290230` | fix(desktop): 无 claim 的新建任务不再弹归属确认窗 |

### Testing

- [OK] cargo test --bin trellis-board-client ownership_inbox → 17 passed；ownership → 47 passed
- [OK] 实机验收（真实 team 服务端 + trellis-agent headless 客户端，双 taskSpace）：AC1 不弹窗且提示保留未上传、AC2 start 后提示消失并恢复同步、AC3 冲突 claims 仍发射事件

### Status

[OK] **Completed**

### Next Steps

- GUI 窗口级证据未取：debug 构建未启用 custom-protocol，客户端加载 devUrl；如需目视确认需以 --features custom-protocol 重建并由该客户端持有 binding 重跑


## Session 78: 添加 Jenkins Windows 客户端构建 Makefile
<!-- trellis-session: v=2 fp=219e7f576b5ab0d9 -->

**Date**: 2026-12-18
**Task**: 添加 Jenkins Windows 客户端构建 Makefile
**Package**: server
**Branch**: `main`

### Summary

新增根目录 Makefile 与产物校验导出脚本 scripts/export-client-outputs.mjs，增强 resolveTauriCommand 的 npx 回退并补充单元测试与文档，实测端到端 make 构建导出三件套至 outputs/ 通过。

### Git Commits

| Hash | Message |
|------|---------|
| `1163a86187d9e239ee0fd033d3dbb1c86b0e9347` | feat(desktop): 新增 Jenkins Windows 客户端构建 Makefile 与 outputs 导出脚本 |

### Status

[OK] **Completed**
