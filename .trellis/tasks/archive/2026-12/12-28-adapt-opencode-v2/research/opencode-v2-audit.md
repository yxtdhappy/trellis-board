# OpenCode 2.0 官方手册与 `v2.6.7` 实测审计报告

- **审计日期**：2026-12-28
- **本机 OpenCode 版本**：`opencode v2.6.7`（`/Users/yhj/.nvm/versions/node/v24.18.0/bin/opencode`）
- **参考官方手册与类型包**：
  - `https://opencode.ai/docs/migrate-v1/`
  - `https://opencode.ai/docs/plugins/`
  - `https://opencode.ai/docs/build/plugins/`
  - `https://opencode.ai/docs/build/plugins/server/`
  - `https://opencode.ai/docs/build/plugins/migrate-v1/`
  - `https://opencode.ai/docs/tools/`
  - `https://opencode.ai/docs/agents/`
  - `https://opencode.ai/docs/commands/`
  - `https://opencode.ai/docs/skills/`
  - `https://opencode.ai/docs/cli/acp/`
  - npm 包 `@opencode/plugin@2.6.7` 类型定义（`dist/promise/{plugin,tool,session,shell}.d.ts`、`dist/message.d.ts`）

## 一、OpenCode 2.0 已验证事实

### 1. 插件入口与 Hook 契约
- V1 插件实现在 V2 中**不再运行**（官方文档明确：`V1 plugin implementations do not run in V2`）。
- V2 插件默认导出 `{ id, setup(ctx) }`；在 `@opencode/plugin@2.6.7` 中，`Plugin.define` 本质上是恒等函数（`export function define(plugin) { return plugin; }`），因此纯对象导出 `{ id, setup }` 等价兼容。
- Hook 注册域：
  - `ctx.session.hook("context", (event) => ...)`：`event` 包含 `{ sessionID, agent, model, system, messages, options, tools }`。
  - `ctx.tool.hook("execute.before", (event) => ...)`：`event` 包含 `{ tool, info?, codemode, sessionID, agent, messageID, id, input }`。
  - `ctx.shell.hook("create.before", (event) => ...)`：`event` 包含 `{ command, cwd, timeout, shell, env }`。
- V2 `session.context` 中消息结构为 `{ role, content }`（不再保证有 V1 的 `{ info, parts }`）。

### 2. 内置工具名与参数 Schema（`v2.6.7` `ctx.tool.list()` 实测）
- **Shell 工具**：工具名为 **`shell`**（不存在 `bash`），入参为：
  - `command: string`（必填）
  - `workdir?: string`
  - `timeout?: number`
  - `background?: boolean`
- **Shell 工具描述原文明确声明**：
  > `The current session ID is available in the OPENCODE_SESSION_ID environment variable.`
- **Subagent 工具**：工具名为 **`subagent`**（不存在 `task`），入参为：
  - `agent: string`（必填，不再是 `subagent_type`）
  - `description: string`（必填）
  - `prompt: string`（必填）
  - `model?: string`
  - `sessionID?: string`
- 完整工具 ID 列表（实测）：`patch`, `edit`, `glob`, `grep`, `generate_image`, `generate_video`, `classify`, `opencode_session_rename`, `opencode_session_move`, `opencode_worktree_create`, `opencode_worktree_list`, `opencode_worktree_remove`, `opencode_models`, `opencode_list_mcp_events`, `opencode_list_mcp_resources`, `opencode_read_mcp_resource`, `question`, `read`, `automation_*`, `opencode_session_*`, `shell`, `skill`, `subagent`, `webfetch`, `websearch`, `write`。

### 3. 嵌套命令命名（`v2.6.7` `opencode acp` 实测）
- `.opencode/commands/trellis/<name>.md` 注册后的命令名使用斜杠 `/` 分隔，不再是冒号 `:`。
- 实测 `available_commands_update` 返回：
  `["trellis/continue","trellis/finish-work","trellis/start","trellis-api-e2e","trellis-before-dev", ...]`

### 4. Agents 定义格式
- V1 的 `permission:` 映射（`bash`/`write`/`edit`）已废弃，V2 使用有序 `permissions:` 数组，元素为 `{ action, resource, effect }`，动作名为 `shell`、`edit`、`read`、`glob`、`grep`、`subagent`、`webfetch`、`websearch`、`skill` 等。
- 实测 `opencode v2.6.7` 仍会自动将 V1 frontmatter 翻译为 V2 `permissions`（如 `bash -> shell`、`write/edit -> edit`），但官方 `/docs/agents` 要求新配置直接使用 V2 格式。

### 5. `opencode run` CLI 参数（`v2.6.7` `--help` 实测）
- `--auto`：自动批准未显式拒绝的权限（`Auto-approve permissions that are not explicitly denied`）。
- `--session, -s string`：继续已有会话，或**在不存在时创建**（`Session ID to continue, or to create if it does not exist`）。
- `--log-level`：规范值为小写 `<all|trace|debug|info|warn|warning|error|fatal|none>`（实测暂接受大写 `DEBUG`）。
- `--print-logs`：help 明确注明 `server logs require --standalone`。

### 6. `opencode acp` 协议（`v2.6.7` 实测）
- `opencode acp` 启动 ACP v1 stdio JSON-RPC 服务；裸跑 `opencode` 会启动交互式 TUI。
- 实测 `initialize` 返回：`agentInfo: { name: "OpenCode", version: "2.6.7" }`，`loadSession: true`，`sessionCapabilities.close: {}`，`mcpCapabilities: { http: true, sse: false }`。
- 实测 `session/new` 对 stdio `mcpServers` 的 `env`（对象、数组、省略）均正常创建会话返回 `sessionId`。
- 实测 `trellis-kit/apply.py --platform opencode` 产出的 3 个插件均被 `opencode --print-logs acp` 正常加载且无报错日志。

## 二、当前仓库适配缺口清单

| 优先级 | 文件与位置 | 现状问题 |
|---|---|---|
| P0 | `trellis-kit/overlay/.opencode/plugins/inject-subagent-context.js`（L418-435） | 仅检查 `toolName === "bash"`、`toolName !== "task"` 与 `args.subagent_type`，在 OpenCode 2.0（`shell` / `subagent` / `agent`）下为死代码 |
| P0 | `packages/server/templates/workspace/workspace-template.zip` & `manifest.json`（`0.6.16-template-2`，构建于 2026-11-06） | 归档内 3 个 `.opencode/plugins/*.js` 仍是 V1 工厂函数导出（`MESSAGES_TRANSFORM_HOOK`），`.opencode/package.json` 仍依赖 `@opencode-ai/plugin`，`.opencode/agents/trellis-*.md` 仍是 V1 frontmatter |
| P0 | `plugins/acp-dispatch/server/services/dispatch.js`（L10-14, L286-298） | 零配置自动发现 `opencode` 时使用 `args: []` 裸启动 `opencode`，未与 `generic-dispatch.js`（L157-163）对齐补齐 `['acp']` |
| P1 | `trellis-kit/overlay/.trellis/scripts/common/active_task.py`（L64-114）与 `trellis-kit/overlay/.opencode/lib/trellis-context.js`（L318-345） | 未读取 OpenCode 2.0 原生导出的 `OPENCODE_SESSION_ID` 环境变量，仍假设 OpenCode 不导出会话环境变量 |
| P1 | `trellis-kit/overlay/.trellis/scripts/common/cli_adapter.py`（L408-426） | `opencode run` 漏传 `--auto`、`--session`（新建时）、小写 `debug`，以及 `--print-logs` 配套的 `--standalone` |
| P1 | `trellis-kit/platforms/registry.json`（L43-59）与 `trellis-kit/overlay/.opencode/lib/session-utils.js`（L68） | `commandPrefix` 仍为 `"/trellis:"`、提示 `Run /trellis:finish-work`；`capabilities.agents` 与 `capabilities.hooks` 仍为 `false` |
| P2 | `trellis-kit/overlay/.opencode/lib/{session-utils,context-visibility,trellis-context}.js` | 残留 V1 SDK 死代码 `hasPersistedInjectedContext`（`client.session.messages`）、`parts`-only `prependEphemeralText`、未使用 V1 导出；且非 Windows `PYTHON_CMD` 误写为 `"python"` |

## 三、已确认正常工作的部分

- `trellis-kit/overlay/.opencode/plugins/session-start.js` 与 `inject-workflow-state.js`：V2 `{ id, setup }` 导出、`api.location.directory`、`api.session.hook("context")`、`event.system.push({ type: "text", text })` 均已在 `v2.6.7` 实测正常加载。
- `.opencode/skills/*` 与 `.agents/skills/*`：`apply.py --platform opencode` 落盘结构符合 V2 Skills 发现规范。
- `plugins/acp-dispatch/server/services/acp-client.js` 与 `generic-dispatch.js`：与 `opencode v2.6.7 acp` 握手、`session/new`（含 stdio `mcpServers`）均正常。
