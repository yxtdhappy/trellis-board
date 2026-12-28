# Design: 完整适配 OpenCode 2.0 插件、ACP 派发与模板

## 1. 总体架构与模块边界

改动收口在 4 个模块内，不引入新依赖、不改动数据库 schema、不改动前端/桌面 Rust 代码：

- **`trellis-kit/`**（权威 OpenCode 模板源、注册表与 overlay）：修复 `inject-subagent-context.js`，清理/对齐 `.opencode/lib/*.js`，纳入 V2 `.opencode/agents/*.md` 与 V2 `.opencode/package.json`，更新 `manifest.json` 与 `platforms/registry.json`。
- **`.trellis/scripts/common/`**（核心脚本，同时通过 `build_overlay.py` 同步到 `trellis-kit/overlay/.trellis/`）：`active_task.py` 识别 `OPENCODE_SESSION_ID`；`cli_adapter.py` 对齐 `opencode run` 的 V2 参数。
- **`plugins/acp-dispatch/server/services/`**（ACP 派发）：复用 `resolveCommandArgs` 让 `dispatch.js` 与 `generic-dispatch.js` 保持零配置 `opencode acp` 一致性。
- **`packages/server/templates/workspace/`**（服务端模板归档）：同步归档内 `.opencode/` 为 V2 格式，升级版本至 `0.6.16-template-3` 并重算全部哈希。

## 2. `inject-subagent-context.js` V2 Hook 契约

依据 `@opencode/plugin@2.6.7` 的 `ToolHooks["execute.before"]` 类型定义与 `v2.6.7` 实测 schema：

```ts
{
  tool: string
  info?: Info
  codemode: boolean
  sessionID: Session.ID
  agent: Agent.ID
  messageID: SessionMessage.ID
  id: Tool.CallID
  input: unknown
}
```

- **Shell 工具拦截**：
  - 判定条件：`toolName === "shell" || toolName === "bash"`。
  - 读取与就地改写 `event.input.command`（兼容 `cmd`）。
  - 注意：`OPENCODE_SESSION_ID` 在 OpenCode 2.0 中已由宿主注入，但仍保留 `TRELLIS_CONTEXT_ID` 前缀注入作为显式覆盖与旧版本兜底；`commandStartsWithTrellisContext` 避免重复注入。
- **Subagent 工具拦截**：
  - 判定条件：`toolName === "subagent" || toolName === "task"`。
  - 读取角色字段：`const rawSubagentType = args.agent || args.subagent_type || ""`。
  - 幂等守卫：若 `originalPrompt.includes("<!-- trellis-hook-injected -->")` 则直接返回，避免重复包裹。
  - 就地改写 `args.prompt = newPrompt`（保持原引用，不替换整个 `event.input` 对象）。
- **保持兼容**：V1 的 `bash` / `task` / `subagent_type` 均作为次选分支保留，不影响存量 V1/过渡版本环境。

## 3. 会话身份 `OPENCODE_SESSION_ID` 统一契约

- **`.trellis/scripts/common/active_task.py`**：
  - 在 `_ENV_SESSION_KEYS` 中 `("dsh", ...)` 之后新增：
    ```python
    # REAL (verified 2026-12-28 against OpenCode v2.6.7 live shell tool schema:
    # "The current session ID is available in the OPENCODE_SESSION_ID environment variable.")
    ("opencode", ("OPENCODE_SESSION_ID",)),
    ```
  - 解析出的 context key 固定为 `opencode_<sanitized_id>`，与 JS 侧 `buildContextKey("opencode", "session", sessionID)` 完全一致。
  - 注意：保留 `dsh` 在首位，防止 DSH 嵌套在其他宿主内时被误认。
- **`trellis-kit/overlay/.opencode/lib/trellis-context.js`**：
  - `getContextKey(platformInput = null)` 解析顺序：
    1. `process.env.TRELLIS_CONTEXT_ID`（显式覆盖）
    2. `platformInput` 中的 `session_id`/`sessionId`/`sessionID`、`conversation_id`...、`transcript_path`...
    3. `process.env.OPENCODE_SESSION_ID`（映射到 `buildContextKey("opencode", "session", value)`）
  - 同步更新文件内关于 OpenCode 1.17/1.18 不导出环境变量的陈旧注释。

## 4. `acp-dispatch` 零配置参数归一化

- 在 `plugins/acp-dispatch/server/services/generic-dispatch.js` 中导出既有函数 `resolveCommandArgs({ paramsArgs, configArgs, agent, explicitCommand })`（最小改动，不新增额外文件）。
- 行为规则：
  1. 若调用方显式传入 `paramsArgs` 数组，原样使用。
  2. 若配置中 `configArgs` 非空数组，原样使用。
  3. 若 `!explicitCommand && String(agent || '') === 'opencode'`，返回 `['acp']`。
  4. 其他情况返回 `[]`。
- `plugins/acp-dispatch/server/services/dispatch.js`：
  - 引入 `resolveCommandArgs`。
  - 在 `startDispatch()` 初始化时记录 `const explicitCommand = Boolean(config.command)`（必须在首次 `ensureCommand()` 回填 `config.command` 之前捕获，以区分“用户显式配置了命令”和“从 PATH 自动发现”）。
  - 在 `newClient()` 中使用 `resolveCommandArgs({ configArgs: config.args, agent: config.agent, explicitCommand })` 传入 `AcpClient`。
  - 补充单测验证：零配置发现 `opencode` 时实际 spawn 参数为 `['acp']`；显式配置 `args` 时按配置参数启动。

## 5. `.opencode/agents/*.md`、`.opencode/package.json` 与注册表

### 5.1 Native V2 Agents frontmatter
将 3 个文件纳入 `trellis-kit/overlay/.opencode/agents/`，移除 V1 `permission:` 映射与 `write`/`bash` 动作名，改用 V2 有序 `permissions` 数组：

- `trellis-implement.md` / `trellis-check.md`：
  ```yaml
  ---
  description: ...
  mode: subagent
  permissions:
    - action: read
      resource: "*"
      effect: allow
    - action: edit
      resource: "*"
      effect: allow
    - action: shell
      resource: "*"
      effect: allow
    - action: glob
      resource: "*"
      effect: allow
    - action: grep
      resource: "*"
      effect: allow
    - action: "mcp__exa__*"
      resource: "*"
      effect: allow
  ---
  ```
- `trellis-research.md`：同上，额外增加 `{ action: "mcp__chrome-devtools__*", resource: "*", effect: "allow" }`。
- 正文完整保留既有防递归守卫、`<!-- trellis-hook-injected -->` 双路径加载协议与报告/工作流要求。

### 5.2 V2 `.opencode/package.json`
纳入 `trellis-kit/overlay/.opencode/package.json`：
```json
{
  "dependencies": {
    "@opencode/plugin": "^2.6.0"
  }
}
```
注：3 个 Trellis 插件本身零外部依赖，仅作声明对齐，避免继续指向已废弃的 V1 `@opencode-ai/plugin`。

### 5.3 `trellis-kit/manifest.json` & `trellis-kit/platforms/registry.json`
- `manifest.json` 新增 4 个 `platform: "opencode"` 组件：
  - `opencode-package-json` → `.opencode/package.json`
  - `opencode-agent-implement` → `.opencode/agents/trellis-implement.md`
  - `opencode-agent-check` → `.opencode/agents/trellis-check.md`
  - `opencode-agent-research` → `.opencode/agents/trellis-research.md`
- `platforms/registry.json` 更新 `opencode` 项：
  ```json
  "opencode": {
    "name": "OpenCode",
    "configDir": ".opencode",
    "capabilities": {
      "commands": true,
      "skills": true,
      "agents": true,
      "hooks": true,
      "settings": false
    },
    "paths": {
      "commands": ".opencode/commands/trellis",
      "skills": ".opencode/skills",
      "agents": ".opencode/agents",
      "plugins": ".opencode/plugins"
    },
    "commandPrefix": "/trellis:" -> "/trellis/"
  }
  ```

## 6. `workspace-template.zip` 重建策略

- 目标版本：`0.6.16-template-3`（保持 `templateVersion`/`cliVersion`/`projectVersion` 均为 `0.6.16`，仅递增板端修订号）。
- 方式：解包现有 `packages/server/templates/workspace/workspace-template.zip`，仅更新：
  - `.opencode/plugins/{session-start,inject-workflow-state,inject-subagent-context}.js`（同步自 `trellis-kit/overlay/.opencode/plugins/`）
  - `.opencode/lib/{context-visibility,session-utils,trellis-context}.js`（同步自 `trellis-kit/overlay/.opencode/lib/`）
  - `.opencode/agents/trellis-{implement,check,research}.md`（同步自 `trellis-kit/overlay/.opencode/agents/`）
  - `.opencode/package.json`（同步自 `trellis-kit/overlay/.opencode/package.json`）
  - `.opencode/commands/trellis/start.md`（修正过时的“无 session-start hook”描述为反映 V2 插件可自动加载、命令作为手动回退）
  - `template-manifest.json`（`version: "0.6.16-template-3"`）
- 保持其余 `.trellis/`、`.agents/`、`.codex/` 文件不变；按稳定字典序重新压缩；重算并更新 `packages/server/templates/workspace/manifest.json` 的 `version`、`createdAt`、`sha256`、`bytes`、`entryCount`、`fileCount`、`files`。
- 同步更新 `packages/server/templates/workspace/README.md` 与 `packages/server/test/team-workspace-template.test.js` 中的模板版本断言。

## 7. `cli_adapter.py` 与 `.opencode/lib/` 清理

- **`.trellis/scripts/common/cli_adapter.py`**：
  - `build_run_command()` 中 `opencode` 分支：
    - `if skip_permissions: cmd.append("--auto")`
    - `if session_id: cmd.extend(["--session", session_id])`
    - `if verbose: cmd.extend(["--log-level", "debug", "--print-logs", "--standalone"])`
  - 检查仓库内 `supports_session_id_on_create` 的所有引用：若无强依赖仅限 Claude，更新为 `self.platform in ("claude", "opencode")` 并同步注释；若有外部约束则在实施时说明。
- **`trellis-kit/overlay/.opencode/lib/session-utils.js`**：
  - `PYTHON_CMD = platform() === "win32" ? "python" : "python3"`
  - `Run /trellis:finish-work` → `Run /trellis/finish-work`
  - 移除死代码 `hasPersistedInjectedContext`（先全仓搜索确认零引用）以及若无引用则一并移除 `hasInjectedTrellisContext` / `markContextInjected` 等仅服务于它的辅助函数。
- **`trellis-kit/overlay/.opencode/lib/trellis-context.js`**：
  - `PYTHON_CMD = platform() === "win32" ? "python" : "python3"`
  - `getContextKey` 接入 `process.env.OPENCODE_SESSION_ID`。
- **`trellis-kit/overlay/.opencode/lib/context-visibility.js`**：
  - `prependEphemeralText` 支持 V2 `{ role, content }` 消息（当 `Array.isArray(original.content)` 时克隆并前置 `{ type: "text", text }`；否则保留 `parts` 兼容逻辑）。
  - 全仓检索确认零引用后移除未使用的 V1 导出（如 `MESSAGES_TRANSFORM_HOOK`、`insertSyntheticTextPart`、`platformInputFromMessages` 等）。

## 8. 兼容性、风险与回滚

- **V1 过渡兼容**：`inject-subagent-context.js` 保留 `bash` / `task` / `subagent_type` 兼容分支，不会中断仍在运行 V1 的用户。
- **缓存与完整性**：`workspace-template.zip` 递增版本号与 SHA-256，防止客户端缓存旧包；`readWorkspaceTemplate()` 启动时强校验每一条文件哈希。
- **Windows / macOS / Linux 跨平台**：保持 `windowsHide: true` 与 `CREATE_NO_WINDOW`；修复 `PYTHON_CMD` 后 macOS/Linux 默认使用 `python3`。
- **回滚方案**：无数据库迁移、无外部协议变更，全部变更可按提交安全回退。
