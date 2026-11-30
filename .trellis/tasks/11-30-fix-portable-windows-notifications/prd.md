# PRD：统一桌面端 Windows 系统通知（启动自注册 AUMID 并统一走 tauri-plugin-notification）

## 1. 目标与背景

解决 Windows 绿色免安装（portable ZIP）正式版客户端中，通过 `tauri-plugin-notification` 发出的自动更新通知与同步冲突/差异通知被系统静默丢弃的问题，并将全客户端三处系统通知（任务认领/移交终态、同步冲突/差异/归属、客户端新版本更新）统一收口到同一套 `tauri-plugin-notification` 机制，确保全部通知在免安装绿色版下稳定弹出并支持点击回调。

## 2. 排查结论与已确认事实

1. **客户端内三处系统通知现状**：
   - `packages/desktop/src-tauri/src/agent_service.rs:385-393`（`notify_handoff_terminal`，任务认领/移交终态通知）：原采用自研 `show_windows_toast`（`agent_service.rs:598`）通过 PowerShell 子进程发送 `ToastText02` 绕过便携版 AUMID 限制，不支持点击回调。
   - `packages/desktop/src-tauri/src/agent_service.rs:396-414`（`notify_control`，同步冲突/差异/归属通知，提交 `1190200e` 引入）：调用 `self.app.notification().builder().title(...).body(...).show()`。
   - `packages/desktop/src-tauri/src/update.rs:358-378`（`notify`，客户端新版本更新通知，提交 `34918553` 引入）：同样调用 `app.notification().builder().title(...).body(...).show()`。
2. **根因确认**：
   - `tauri-plugin-notification` 2.8.1 在 Windows `debug` 模式下借用 PowerShell AUMID，但在 `release` 构建下使用 `tauri.conf.json` 的 `identifier`（`com.trellisboard.client`）发送 `ToastGeneric` 通知。
   - 本项目只分发绿色免安装 ZIP，本机实测 `HKCU:\Software\Classes\AppUserModelId\com.trellisboard.client` 不存在（`False`），导致 Windows 静默丢弃 `tauri-plugin-notification` 发出的通知且接口仍返回 `Ok(())`。

## 3. 需求范围（In Scope）

- **R1. 启动期自动注册当前用户 AUMID**：
  - 在 `packages/desktop/src-tauri/src/windows_toast.rs` 使用原生 Win32 Registry API（`windows` crate `Win32_System_Registry` feature，无需管理员权限、不新增 crate、不拉起控制台子进程），向 `HKCU\Software\Classes\AppUserModelId\<identifier>`（即 `com.trellisboard.client`）写入 `DisplayName`（当前应用显示名）和 `IconUri`（将内置 `icons/icon.png` 释放到 `%LOCALAPPDATA%\TrellisBoard\data\toast-icon.png`）；写入前先读取比对，若现有键值已一致则直接跳过写入。
  - 在 `packages/desktop/src-tauri/src/main.rs` `.setup()` 阶段、注册通知点击回调与启动更新器之前调用 `windows_toast::register_aumid(&handle)`。
  - 注册失败时仅记录 `logging::warn`，不得阻塞客户端启动；非 Windows 平台编译为空实现。
- **R2. 统一三处系统通知实现并移除 PowerShell Toast 绕行**：
  - 将 `packages/desktop/src-tauri/src/agent_service.rs` 中的 `notify_handoff_terminal` 改为调用 `self.app.notification().builder().title(title).body(body).show()`（失败时记 `logging::warn`），与其他两处通知（`notify_control`、`update::notify`）保持完全一致，且点击通知可触发既有的 `register_notification_tap` 拉起主窗口。
  - 删除 `agent_service.rs` 中不再使用的 `show_windows_toast` 与 `xml_escape` 辅助代码。
- **R3. 单元测试与规范同步**：
  - 保留并验证 `windows_toast::tests::writes_and_cleans_aumid_registry_entry` 及既有 `agent_service::tests::*`、`update::*` 全部单测通过。
  - 同步更新 `.trellis/spec/desktop/tauri-commands/index.md` 中桌面通知与 AUMID 自注册契约说明。

## 4. 非目标（Out of Scope）

- 不改回 NSIS/MSI 安装器，不向用户开始菜单创建快捷方式。
- 不改动通知去重规则（`update-state.json`）或前端偏好设置中的同步通知档位。

## 5. 验收标准（Acceptance Criteria）

1. `packages/desktop/src-tauri/src/agent_service.rs` 中不再存在 `show_windows_toast` / PowerShell Toast 子进程代码，三处通知均统一通过 `tauri-plugin-notification` 发送。
2. `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml --bin trellis-board-client -- windows_toast:: update:: agent_service::` 全绿。
3. 客户端启动后 `HKCU:\Software\Classes\AppUserModelId\com.trellisboard.client` 自动创建，且包含正确的 `DisplayName` 与 `IconUri`。
4. 正式绿色版删掉 `update-state.json` 后启动，更新通知与同步通知均可正常弹出且点击能拉起窗口。
5. 工作区仅保留本次任务相关变更，无多余无关文件，格式与 LF 行尾检查通过。
