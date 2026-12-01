# 修复 trellis-kit apply Python 启动失败

## 目标

Windows 客户端执行内嵌 `trellis-kit/apply.py` 时，必须保留 Python 初始化所需的系统环境，使已有 Trellis 项目追加编码 Agent 不再因 Python fatal error 中断。

## 背景与已确认事实

- 对方机器的 `desktop.log` 显示客户端 `0.5.18` 使用 `D:\miniConda\python.exe`（Python `3.9.12`）执行 `trellis-kit/apply.py`，退出码为 `1`，stderr 为 `_Py_HashRandomization_Init: failed to get random numbers to initialize Python`。
- `packages/desktop/src-tauri/src/agent/onboarding.rs:596` 只为 kit Python 子进程设置 `PYTHONUTF8=1`。
- `packages/desktop/src-tauri/src/agent/process.rs:110` 在收到 `env` 后执行 `env_clear()`，因此未由调用方重新提供的变量都会从子进程中消失。
- `packages/desktop/src-tauri/src/agent/task_command.rs:954` 已使用 `build_environment(Some(&extra))` 构造保留白名单系统变量的 Python 环境；kit 调用未复用该模式。
- Windows Python 初始化随机哈希种子时需要 `SystemRoot`。本次缺陷发生在脚本运行之前，与 `apply.py` 的业务逻辑错误无关。

## 需求

1. `trellis-kit apply` 的 Python 子进程必须通过现有 `build_environment` 机制构造环境，保留 `SystemRoot`、`PATH` 等既有白名单变量，同时继续设置 `PYTHONUTF8=1`。
2. 不得放宽 `ENV_ALLOWLIST`，不得改为无条件继承完整父进程环境，也不得新增另一套环境变量白名单。
3. 新增回归测试，证明 kit Python 环境同时包含 `SystemRoot` 和 `PYTHONUTF8=1`，防止后续再次用只含单项变量的 environment map 覆盖系统环境。
4. 保持现有 Python 解释器发现规则、错误码 `KIT_APPLY_FAILED`、超时和输出截断行为不变。

## 验收标准

- [ ] Windows 上执行 `trellis-kit apply` 时，Python 子进程环境包含宿主提供的 `SystemRoot`，并包含 `PYTHONUTF8=1`。
- [ ] 使用 Miniconda Python `3.9.12` 的等价复现场景不再出现 `_Py_HashRandomization_Init` 或 `Python runtime state: preinitialized`；失败时只会是正常的脚本级错误（如有）。
- [ ] 回归测试能分别断言 `SystemRoot` 被保留、`PYTHONUTF8` 被注入，且新增变量不会替换白名单系统变量。
- [ ] `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml` 通过。
- [ ] 发布后的客户端在对方机器上重新关联项目并追加 Pi Agent，能够正常完成 `trellis-kit apply`。

## 不包含

- 不修复 Node 20 缺少 `node:module.registerHooks` 的兼容问题；该项属于独立的 Node 启动缺陷。
- 不修改 Python 版本探测、Python 安装器、Conda 环境或用户机器上的 Python 配置。
- 不修改 Agent 选择 UI、项目关联协议、`apply.py` 覆盖内容或错误码契约。

## 待确认问题

无。
