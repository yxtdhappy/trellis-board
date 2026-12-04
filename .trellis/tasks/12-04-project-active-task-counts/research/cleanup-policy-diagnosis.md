# 临时目录清理被执行策略拦截：诊断与处理

日期：2026-12-04。用户要求排查并处理此前 blocked by policy，继续 inline，不使用子智能体。

## 确认的根因

- 本机 codex-cli 为 0.174.0；用户配置 approval_policy=never、sandbox_mode=danger-full-access，Windows sandbox 日志确认 disabled。
- 用户/项目配置层未找到自定义 .rules 文件。拒绝发生在 CreateProcess 之前，本次线程日志在 16:57:31、16:59:42（Asia/Shanghai）记录原命令被拒绝；不是 Windows 文件权限错误。
- 核对 OpenAI 源码 tag rust-v0.174.0：windows_dangerous_commands.rs 的 has_force_delete_cmdlet 检测同一命令段内的删除命令和强制参数，exec_policy.rs 在 Never 审批模式下将危险命令直接判为 Forbidden。
- 因此原先“自动审批拒绝”应更准确地表述为“Codex 内置危险命令执行策略拦截”。不启用文件系统沙箱并不等于取消命令安全判断。
- 检测还有保守误判：通过 PowerShell here-string 写入诊断文档时，示例文本中的删除命令和强制参数也触发同样拒绝。该记录写入未执行；改为普通描述后写入。未隐藏或执行被禁止的命令。

## 已完成处理

1. 核对唯一目标 C:/projects/_trellis-board-e2e/project-active-task-counts：378个文件，11,086,621字节，无链接/reparse point、只读、系统或隐藏条目；验收端口无监听。
2. 校验绝对路径与预期完全一致，先执行普通删除的 WhatIf，确认仅涉及本轮临时目录。
3. 使用 PowerShell 原生命令进行普通删除，保留文件保护语义和错误停止行为：

```powershell
Remove-Item -LiteralPath 'C:\projects\_trellis-board-e2e\project-active-task-counts' -Recurse -ErrorAction Stop
```

4. 返回成功；Test-Path 确认临时目标已不存在，仓库内 research/evidence 仍存在。
5. 未修改审批配置、执行规则或系统ACL；未更换解释器绕过限制；未添加全局删除allow规则。

## 后续约定

普通验收临时数据清理不默认使用强制模式；先核对绝对路径、保护属性和进程占用。遇到受保护条目应单独诊断。文档示例可能触发保守词法检测时，可用普通描述记录，不能将真实危险操作藏进编码或其它解释器。

## 与本机版本一致的来源

- https://raw.githubusercontent.com/openai/codex/rust-v0.174.0/codex-rs/shell-command/src/command_safety/windows_dangerous_commands.rs
- https://raw.githubusercontent.com/openai/codex/rust-v0.174.0/codex-rs/core/src/exec_policy.rs

本轮仅补充诊断和清理记录，不修改产品代码，不执行提交/归档。
