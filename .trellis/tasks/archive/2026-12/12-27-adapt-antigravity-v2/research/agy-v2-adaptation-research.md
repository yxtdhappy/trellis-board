# Research: Antigravity 2.0 适配规范与现状调研

- **Query**: 将 trellis-board 生成的 Antigravity 模板从 AGY 1.0 适配升级到 AGY 2.0
- **Scope**: mixed（AGY 2.0 内置与官方规范 + 上游 `@mindfoldhq/trellis@0.6.17` + 本仓库源码）
- **Date**: 2026-12-27

## Findings

### 1. AGY 2.0 自定义规范

来源：内置技能 `agy-customizations`（`SKILL.md` 及 `docs/rules.md`、`docs/skills.md`、`docs/hooks.md`、`docs/plugins.md`、`docs/json_configs.md`）、`migrate-workflows`、`plugin`，以及 `antigravity.google` 自定义子代理文档。

- **标准化工作区根目录**：`.agents/`（同时仍兼容扫描 `.agent/`、`_agents/`、`_agent/`）。
- **技能（Skills）**：
  - 路径：`.agents/skills/<name>/SKILL.md`（支持 `scripts/`、`references/`、`examples/`、`resources/` 子目录）。
  - 原生支持 `/<name>` 斜杠命令、语义触发与多文件目录。
  - 弃用说明：`.agent/workflows/*.md` 与 `.agents/workflows/*.md` 已弃用，继续保留会触发 `migrate-workflows` 迁移提示；若 `.agent/skills/` 与 `.agents/skills/` 同时存在同名技能，易产生冲突。
- **规则（Rules）**：
  - 目录级 `AGENTS.md` / `GEMINI.md` 自动从 CWD 向上遍历至仓库根加载，按解析路径去重。
  - `trellis-kit/apply.py` 已负责同步根 `AGENTS.md` 的 `TRELLIS-BOARD` 受控规则块。
- **自定义子代理（Custom Agents / Subagents）**：
  - 发现路径：`.agents/agents/<name>.md` 或 `.agents/agents/<name>/agent.md`（亦支持 `.agents/agents.json` 显式映射）。
  - YAML frontmatter 字段：`name`、`description`、`model`（`inherit` / `pro` / `flash` / `flash_lite`）、`mainAgent`（bool）、`subagent`（bool）、`tools` / `skills`。
  - 主会话通过 `invoke_subagent` 调度，参数包含 `TypeName`、`Role`、`Prompt`、`Model`、`Workspace`。
- **生命周期 Hooks（`.agents/hooks.json`）**：
  - 顶层为命名 hook 对象，每个命名 hook 可配置 `enabled` 与各事件数组。
  - 支持事件：
    - `SessionStart`（扁平 handler 列表）：输入含 `conversationId`、`workspacePaths`、`transcriptPath`、`artifactDirectoryPath`、`modelName`、`lastUserInput`、`hookEventName`、`cwd`；输出 `{"injectSteps": [{"systemMessage": {"systemMessage": "..."}}]}`（或 `{}`）。
    - `PreInvocation`（扁平 handler 列表）：在**每次**模型调用前触发，输入额外含 `invocationNum`（`0` 为本轮首次模型调用，工具返回后为 `1, 2, ...`）与 `initialNumSteps`；因此轮级提示必须门控 `invocationNum == 0` 避免重复注入。输出严格按 `PreInvocationHookResult` protojson 解析，**禁止**未知顶层键（如 `additionalContext`）。
    - `PreToolUse`（按 `matcher` 正则分组，`hooks` 列表）：输入含 `toolCall: {"id", "name", "args"}`、`stepIdx` 及通用字段。
      - `run_command`：命令位于 `toolCall.args.CommandLine`。
      - `invoke_subagent`：参数位于 `toolCall.args.{TypeName, Role, Prompt, ...}`。
      - 输出支持 `{"decision": "allow", "overwrite": {"Prompt": "..."}}`（浅层顶层合并改写工具参数）；无改写时返回 `{}`。
    - 协议约束：所有 JSON 字段为 camelCase protojson，严格校验，出错 fail-open（用户/工作区 `PreToolUse` 仍尊重合法 `decision`）。
  - **关键工作目录与执行契约**：
    - `hooks.json` 的 `type: "command"` 由 Unix `sh -c` / Windows `cmd /c` 执行。
    - hook 进程的 **cwd 是 `hooks.json` 所在目录（即 `<repo>/.agents/`）**，不是仓库根 `<repo>/`。
    - 因此 `command` 中可使用相对路径 `./hooks/<script>.py`，而脚本定位仓库根时应按 `hook_input["cwd"]` → `hook_input["workspacePaths"][0]` → `Path(__file__).resolve().parent.parent.parent`（向上查找 `.trellis/`）的顺序解析。

### 2. 上游 `@mindfoldhq/trellis@0.6.17` 现状

位置：`/Users/yhj/.nvm/versions/node/v24.18.0/lib/node_modules/@mindfoldhq/trellis/`

- `dist/configurators/antigravity.js`：仍为 AGY 1.0，写入 `.agent/workflows/{start,continue,finish-work}.md` 与 `.agent/skills/...`（共 43 个文件，其中包含 4 个多文件内置技能：`trellis-channel`、`trellis-meta`、`trellis-session-insight`、`trellis-spec-bootstrap`，以及 5 个单文件技能：`trellis-before-dev`、`trellis-brainstorm`、`trellis-break-loop`、`trellis-check`、`trellis-update-spec`）。
- `dist/types/ai-tools.js`：将 `antigravity` 配置为 `configDir: ".agent/workflows"`、`extraManagedPaths: [".agent/skills"]`、`agentCapable: false`、`hasHooks: false`。
- 上游 `dist/templates/shared-hooks/` 已提供 `session-start.py`、`inject-workflow-state.py`、`inject-subagent-context.py`、`inject-shell-session-context.py`，但均按 Claude/Codex/Gemini 协议实现（`hookSpecificOutput.additionalContext`、`tool_input.command`），不能直接原样用于 AGY 2.0。
- `trellis-board` 的既有分发模式（参考 OpenCode 2.x 适配提交 `3e40ce4c`）：先执行 `@mindfoldhq/trellis@0.6.17` 的 `init` / `agent_only_init.mjs`，再套用客户端内嵌的 `trellis-kit/apply.py --force --platform <id>`。

### 3. 本仓库触点清单

| 文件 | 现状与问题 |
|---|---|
| `trellis-kit/platforms/registry.json` | `antigravity` 仍指向 `.agent/workflows`、`.agent/skills`，无 `sharedSkills`，`agents: false`、`hooks: false` |
| `trellis-kit/manifest.json` | 缺少 `antigravity` 专属 `.agents/hooks.json`、`.agents/hooks/*.py`、`.agents/agents/*.md`；未打包 `active_task.py` / `cli_adapter.py` |
| `trellis-kit/apply.py` | 仅复制 manifest 项，无上游 `.agent/skills` 迁移、无 `.agent/` Trellis 1.0 残留清理、无 `hooks.json` `{{PYTHON_CMD}}` 渲染 |
| `trellis-kit/build_overlay.py` | 若源仓库缺失被 gitignore 的平台目录（如 `.claude/`、`.opencode/`、`.agents/hooks/` 等），会直接报错退出 |
| `trellis-kit/README.md` | 仍将 `antigravity` 技能根描述为 `.agent/skills` |
| `.trellis/workflow.md` | 5 处仍将 `Antigravity` 列在 `[codex-inline, Kilo, Antigravity, Devin, DeepSeek Harness]` 中 |
| `.trellis/scripts/common/task_store.py` | `_SUBAGENT_CONFIG_DIRS` / `_has_subagent_platform()` 未识别 AGY 2.0（`.agents/hooks.json` / `.agents/agents`） |
| `.trellis/scripts/common/active_task.py` | `_KNOWN_PLATFORMS` 缺 `"antigravity"`；`TASK_SESSION_COMMANDS` 缺 `"create"`，导致 `task.py create` 无法消费 shell-ticket 绑定会话 |
| `.trellis/scripts/common/cli_adapter.py` | `antigravity` 仍硬编码 `.agent` 与 `.agent/workflows/{name}.md`，`detect_platform` 只查 `.agent/workflows` |
| `packages/shared/trellis-agent-tools.js` | `presencePaths` 只有 `['.agent/workflows', '.agent/skills']`；`TRELLIS_AGENT_SKILL_TARGETS` 中 `antigravity` 未并入 `.agents/skills` |
| `packages/shared/test/trellis-agent-tools.test.js` | 断言绑定旧 `agents-shared.agents = ['codex', 'pi', 'dsh']` |
| `packages/desktop/src-tauri/src/agent/trellis_cli.rs` | `AGENT_TOOLS` 中 `antigravity.presence_paths` 只有 `&[".agent/workflows", ".agent/skills"]` |
| `packages/desktop/src-tauri/build.rs` | 自动收集 `trellis-kit/**` 全部 UTF-8 文本文件内嵌至 EXE（无需额外改动，但必须保证新增文件均为 UTF-8 且不含 `__pycache__`） |
| `packages/server/plugins/agent-skill-service.js` | 复用 `TRELLIS_AGENT_SKILL_TARGETS`，随 `shared` 改动自动生效 |
| `packages/server/test/agent-skill-service.test.js` | 当前用例同时创建 `.agent` 与 `.codex` 等目录，需补齐纯 AGY 2.0 与存量 1.0 验证 |

### 4. Related Specs

- `.trellis/spec/backend/desktop-agent-runtime.md` — 桌面端 Agent 初始化、Agent-only、`trellis-kit` 内嵌与 `.gitignore` 契约
- `.trellis/spec/backend/quality-guidelines.md` — 后端代码质量与错误处理规范
- `.trellis/spec/guides/task-state-contract.md` — 任务状态证据闭环契约
- `.trellis/spec/guides/cross-layer-thinking-guide.md` — 跨层一致性检查指南

## Caveats / Not Found

- `packages/server/templates/workspace/workspace-template.zip` 为服务端分发的 opencode/codex 脚手架归档，不包含 `antigravity`，不在本次改动范围内。
- `trellis-board` 仓库根 `.gitignore` 忽略 `.agents/`，因此 `.agents/hooks*`、`.agents/agents/*` 的权威分发源位于 `trellis-kit/overlay/.agents/`（与 `.claude/`、`.codex/`、`.opencode/` 一致）。
- `packages/desktop/src-tauri/src/agent/onboarding.rs` 已统一将 `/.agents/` 写入项目根 `.gitignore` 的本机状态小节，因此 `trellis_cli.rs` 的 `antigravity.gitignore_paths` 保留 `&["/.agent/"]` 即可，避免破坏既有去重与存量兼容逻辑。
