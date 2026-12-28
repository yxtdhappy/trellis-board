# PRD: 完整适配 OpenCode 2.0 插件、ACP 派发与模板

## 背景

对照 OpenCode 2.0 官方手册、`@opencode/plugin@2.6.7` 类型定义与本机 `opencode v2.6.7` 实测，`trellis-board` 当前仅完成了 OpenCode 2.0 插件入口迁移（`session-start.js` / `inject-workflow-state.js`）及通用 ACP 派发（`generic-dispatch.js`），在多个核心交付面上仍存在 V1 残留或阻断性缺陷（完整证据见 [research/opencode-v2-audit.md](research/opencode-v2-audit.md)）：

1. `inject-subagent-context.js` 仍拦截已不存在的 V1 工具名 `bash` / `task` 与参数 `subagent_type`，导致 OpenCode 2.0 下 Shell 会话注入与子代理上下文注入完全失效。
2. 服务端分发的 `packages/server/templates/workspace/workspace-template.zip`（`0.6.16-template-2`）仍打包着纯 V1 的 OpenCode 插件、`@opencode-ai/plugin` 依赖与 V1 Agent frontmatter，导致从服务端模板初始化的工作区在 OpenCode 2.0 中插件不运行。
3. `plugins/acp-dispatch/server/services/dispatch.js` 在零配置自动发现 `opencode` 时未附加 `['acp']`，会直接裸起 TUI 而非 ACP 服务。
4. 未接入 OpenCode 2.0 原生导出的 `OPENCODE_SESSION_ID` 环境变量。
5. `cli_adapter.py` 的 `opencode run` 参数、斜杠命令前缀（`/trellis:` vs `/trellis/`）、`registry.json` 能力元数据、以及 `.opencode/agents/*.md` / `.opencode/package.json` 均停留在 V1 语义。
6. `.opencode/lib/` 中残留 V1 死代码及非 Windows 下 `PYTHON_CMD` 笔误。

## 目标

将 `trellis-board` 中所有 OpenCode 相关交付面（`trellis-kit` overlay 与平台注册表、`.trellis/` 核心脚本、`acp-dispatch` 插件、服务端 `workspace-template.zip`）完整升级并对齐至 OpenCode 2.0 官方规范（以 OpenCode `v2.6.7` 及 V2 官方手册为准），确保从零配置派发、插件 Hook、子代理上下文注入、会话识别到模板分发的全链路闭环可用。

## 功能需求

### FR-1：V2 插件与子代理/Shell 拦截修复

- 修复 `inject-subagent-context.js`，支持 OpenCode 2.0 的 `shell` 与 `subagent` 工具（读取 `agent` 字段），同时保留对 V1 `bash` / `task` / `subagent_type` 的兼容。
- 为子代理 Prompt 注入增加幂等防重入保护（已含 `<!-- trellis-hook-injected -->` 标记时不重复包裹）。
- 确保 `session-start.js` 与 `inject-workflow-state.js` 在 OpenCode 2.0 上稳定注入上下文，且 `prependEphemeralText` 兜底路径兼容 V2 消息结构。

### FR-2：V2 原生会话身份 `OPENCODE_SESSION_ID` 对齐

- Python 核心脚本（`active_task.py`）与 OpenCode JS 工具库（`trellis-context.js`）均识别 OpenCode 2.0 导出的 `OPENCODE_SESSION_ID` 环境变量。
- 统一 context key 格式为 `opencode_<session_id>`，确保 Python `task.py` 与 JS 插件读写同一个会话指针文件。
- 保留 `TRELLIS_CONTEXT_ID` 显式覆盖最高优先级及 Shell 命令前缀注入作为兼容兜底。

### FR-3：`acp-dispatch` 零配置 `opencode acp` 主链路闭环

- `acp-dispatch` 的任务自动派发与面板会话（`dispatch.js`）在零配置自动发现 `opencode` 时，与 `generic-dispatch.js` 行为一致，自动附加 `['acp']` 参数启动 ACP 服务。
- 显式配置 `args` 或使用显式自定义非自动发现命令时，保持原有参数行为不受影响。

### FR-4：服务端 `workspace-template.zip` V2 同步

- 更新服务端分发的工作区模板归档及清单（版本升级为 `0.6.16-template-3`），使归档内的 `.opencode/plugins/*.js`、`.opencode/lib/*.js`、`.opencode/agents/trellis-*.md`、`.opencode/package.json` 及 `.opencode/commands/trellis/start.md` 全部符合 OpenCode 2.0 规范。
- 保持归档内无关工具目录（`.trellis` / `.agents` / `.codex`）稳定，更新清单 SHA-256、字节数、条目数与逐文件哈希并通过校验。

### FR-5：`trellis-kit` OpenCode 2.0 完整资产与元数据对齐

- 将原生 V2 frontmatter 的 `.opencode/agents/trellis-{implement,check,research}.md` 与 V2 `.opencode/package.json` 纳入 `trellis-kit` 托管覆盖。
- 更新 `trellis-kit/platforms/registry.json` 中 `opencode` 的 `capabilities`（`agents: true`、`hooks: true`）、`paths`（补充 `agents`、`plugins`）与 `commandPrefix`（改为 `"/trellis/"`）。
- 同步修正命令提示为 `/trellis/finish-work`。
- 更新 `cli_adapter.py` 中 `opencode run` 的 V2 参数（`--auto`、`--session`、小写 `debug`、`--standalone` 与 `--print-logs` 配套）。

### FR-6：清理 V1 死代码与跨平台脚本修复

- 清理 `.opencode/lib/` 中不再使用的 V1 SDK / Hook 遗留死代码（确认零引用后移除）。
- 修复非 Windows 环境下 `PYTHON_CMD` 误写为 `"python"` 导致仅安装 `python3` 的 macOS/Linux 上静默失败的问题。

## 非目标（Non-Goals）

- 不修改或 fork 上游 `@mindfoldhq/trellis@0.6.17` npm 包。
- 不新增独立的平台 ID（如 `opencode-v2`），继续沿用 `opencode`。
- 不改动前端 UI 或桌面端 Tauri/Rust 代码（`trellis_cli.rs` 已通过 `.opencode` 探测与内嵌 `trellis-kit/` 自动生效）。
- 不引入新的 npm 运行时依赖（`.opencode/plugins/*.js` 保持零外部依赖纯 ESM，可由 OpenCode 2.0 直接加载）。

## 验收标准

- **AC-1（V2 插件行为单测）**：对 `inject-subagent-context.js` 模拟 OpenCode 2.0 `tool.execute.before` 事件：
  - `tool: "shell"` 时向 `input.command` 注入 `TRELLIS_CONTEXT_ID`；
  - `tool: "subagent"` 且 `input: { agent: "trellis-implement" | "trellis-check" | "trellis-research", prompt: "..." }` 时正确注入 `<!-- trellis-hook-injected -->` 及对应 JSONL / 任务制品；
  - 已含 `<!-- trellis-hook-injected -->` 的 Prompt 不重复包裹；
  - V1 `bash` / `task` / `subagent_type` 兼容路径同样通过；
  - `session-start.js` 与 `inject-workflow-state.js` 在 V2 `session.context` 事件下正确向 `event.system` 输出上下文，兜底分支兼容 V2 `content` 结构。
- **AC-2（`OPENCODE_SESSION_ID` 会话闭环）**：在未设置 `TRELLIS_CONTEXT_ID`、仅设置 `OPENCODE_SESSION_ID=ses_xxx` 时，`active_task.py` 与 `trellis-context.js` 均解析出相同 key `opencode_ses_xxx`，`task.py start` / `current` 与插件读写同一 `.trellis/.runtime/sessions/opencode_ses_xxx.json`。
- **AC-3（`acp-dispatch` 零配置 `opencode acp`）**：在零配置（`command: ''`、`args: []`、`agent: 'opencode'`）从 PATH 发现 `opencode` 时，`dispatch.js` 实际以 `['acp']` 参数启动子进程，与 `generic-dispatch.js` 一致；显式传入 `args` 时按配置参数启动。
- **AC-4（`workspace-template.zip` 完整性与 V2 校验）**：`packages/server/templates/workspace/manifest.json` 版本升为 `0.6.16-template-3`，`readWorkspaceTemplate()` 哈希校验通过；归档内 3 个 `.opencode/plugins/*.js` 为 V2 `setup` 导出且使用 `shell` / `subagent` 钩子；`.opencode/agents/trellis-*.md` 使用 V2 `permissions` 数组；`.opencode/package.json` 不再引用 `@opencode-ai/plugin`。
- **AC-5（`trellis-kit` 一致性与元数据）**：`trellis-kit/apply.py --platform opencode` 正确落盘全部 OpenCode 2.0 资产（3 个 plugin、3 个 lib、3 个 V2 agent、V2 `package.json`、skills）；`registry.json` 中 `opencode` 的 `agents: true`、`hooks: true`、`commandPrefix: "/trellis/"`；`manifest.json` 声明组件与 `overlay/` 及仓库 `.trellis/` 源码一致。
- **AC-6（OpenCode `v2.6.7` 真机加载验证）**：在临时目录执行 `apply.py --platform opencode` 后，使用本机 `opencode --standalone debug agents` 验证 3 个插件无报错加载、3 个 `trellis-*` 子代理以原生 V2 `permissions` 正常解析无废弃告警。
- **AC-7（全量回归测试）**：`yarn test`（含 `scripts/test/trellis-kit.test.js`、`plugins/acp-dispatch/test/*.test.js`、`packages/server/test/team-workspace-template.test.js`）全部通过。
