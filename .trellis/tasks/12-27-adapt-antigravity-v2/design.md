# Design: Antigravity 2.0 模板、Hooks 与子代理分发

## 1. 总体架构与模块边界

沿用 `trellis-board` 既有的「上游 CLI init → 内嵌 `trellis-kit/apply.py` 覆盖」架构（与 OpenCode 2.x 适配一致），不改动上游 `@mindfoldhq/trellis@0.6.17` npm 包：

- **`trellis-kit/`**（权威模板源与安装/迁移器）：描述 AGY 2.0 平台能力与路径、承载 `.agents/hooks.json` / `.agents/hooks/*.py` / `.agents/agents/*.md` 模板、执行 AGY 1.0 → 2.0 技能迁出与残留清理、渲染 `hooks.json` Python 命令。
- **`.trellis/`**（核心工作流与 Python 脚本）：更新 `workflow.md`、`active_task.py`、`task_store.py`、`cli_adapter.py`，同时通过 `trellis-kit/manifest.json` 分发到下游项目。
- **`packages/shared/`**（跨端工具目录单一事实源）：更新 `trellis-agent-tools.js` 中 `antigravity` 的 `presencePaths` 与 `TRELLIS_AGENT_SKILL_TARGETS`。
- **`packages/desktop/src-tauri/`**（桌面客户端）：同步更新 `agent/trellis_cli.rs` 中 `antigravity` 的 `presence_paths`；`build.rs` 自动内嵌整个 `trellis-kit/`，无需新增资源机制。
- **`packages/server/`**（插件技能同步）：`agent-skill-service.js` 直接读取 `TRELLIS_AGENT_SKILL_TARGETS`，无需改业务逻辑，仅补充测试覆盖。

## 2. AGY 2.0 产物布局（`.agents/`）

```text
.agents/
├── hooks.json
├── hooks/
│   ├── session-start.py
│   ├── inject-workflow-state.py
│   ├── inject-subagent-context.py
│   └── inject-shell-session-context.py
├── agents/
│   ├── trellis-implement.md
│   ├── trellis-check.md
│   └── trellis-research.md
└── skills/
    ├── trellis-start/SKILL.md
    ├── trellis-continue/SKILL.md
    ├── trellis-finish-work/SKILL.md
    ├── trellis-brainstorm/SKILL.md
    ├── trellis-check/SKILL.md
    ├── trellis-task-state/SKILL.md
    ├── trellis-api-e2e/...
    └── (由 apply.py 从上游 .agent/skills/ 迁出的 7 个内置技能)
```

`.agents/` 已被桌面端 `onboarding.rs` 的 `AGENTS_DIR_RULE` 统一写入项目根 `.gitignore` 的本机状态小节，因此 `trellis_cli.rs` 的 `antigravity.gitignore_paths` 维持 `&["/.agent/"]` 不变。

## 3. AGY 2.0 Hooks 协议与脚本设计

### 3.1 `.agents/hooks.json`

模板源为 `trellis-kit/overlay/.agents/hooks.json`，严格遵循 AGY 2.0 camelCase protojson schema：

```json
{
  "trellis-workflow": {
    "SessionStart": [
      {
        "type": "command",
        "command": "{{PYTHON_CMD}} ./hooks/session-start.py",
        "timeout": 10
      }
    ],
    "PreInvocation": [
      {
        "type": "command",
        "command": "{{PYTHON_CMD}} ./hooks/inject-workflow-state.py",
        "timeout": 5
      }
    ],
    "PreToolUse": [
      {
        "matcher": "run_command",
        "hooks": [
          {
            "type": "command",
            "command": "{{PYTHON_CMD}} ./hooks/inject-shell-session-context.py",
            "timeout": 5
          }
        ]
      },
      {
        "matcher": "invoke_subagent",
        "hooks": [
          {
            "type": "command",
            "command": "{{PYTHON_CMD}} ./hooks/inject-subagent-context.py",
            "timeout": 10
          }
        ]
      }
    ]
  }
}
```

- **Working Directory 契约**：AGY 2.0 执行命令 hook 时进程 cwd 为 `.agents/`。因此 `command` 使用相对路径 `./hooks/<script>.py`，各脚本解析项目根顺序固定为：
  1. `hook_input["cwd"]`（向上查找 `.trellis/`）
  2. `hook_input["workspacePaths"][0]`（向上查找 `.trellis/`）
  3. `Path(__file__).resolve().parent.parent.parent`（向上查找 `.trellis/`）
- **Python 命令渲染**：`apply.py` 复制 `.agents/hooks.json` 时按目标环境将 `{{PYTHON_CMD}}` 渲染为 `python`（Windows）或 `python3`（Unix）；若环境变量 `TRELLIS_PYTHON` 已设置且非空，优先使用规范化后的命令（含空格时安全加双引号）。幂等校验与 `conflict` 判断均比较**渲染后字节**。
- **跨平台编码与控制台**：4 个脚本均在入口处对 Windows stdin/stdout/stderr 执行 UTF-8 reconfigure；任何 `subprocess.run` 均设置 `CREATE_NO_WINDOW if os.name == "nt" else 0`；失败或非目标事件一律输出 `{}` 并以 exit 0 返回（fail-open）。

### 3.2 四个 Hook 脚本精确契约

| 脚本 | 触发事件 | 核心逻辑 | stdout 输出 |
|---|---|---|---|
| `session-start.py` | `SessionStart` | 以 `platform="antigravity"` 解析开发者、Git 状态、当前任务状态、Spec 索引及 `workflow.md` 的 Phase Index（剥离 `[workflow-state:*]` 块）；若检测到子代理会话特征或 `TRELLIS_HOOKS=0` / `TRELLIS_DISABLE_HOOKS=1` / `ANTIGRAVITY_NON_INTERACTIVE=1`，跳过 | `{"injectSteps": [{"systemMessage": {"systemMessage": "<context>"}}]}` 或 `{}` |
| `inject-workflow-state.py` | `PreInvocation` | 仅在 `int(input_data.get("invocationNum", 0)) == 0` 时执行；检查禁用环境变量、`skip_keyword`（默认 `no-trellis`，匹配 `lastUserInput`）与子代理豁免标记；读取 `.trellis/workflow.md` 的 `[workflow-state:<STATUS>]` 块构造 `<workflow-state>` | `{"injectSteps": [{"systemMessage": {"systemMessage": "<workflow-state>..."}}]}` 或 `{}` |
| `inject-shell-session-context.py` | `PreToolUse` (`run_command`) | 读取 `toolCall.args.CommandLine`；解析 `task.py` 子命令（`create` / `start` / `current` / `finish`）；仅当命中且输入含会话身份（`conversationId` 等）时，调用 `resolve_context_key(hook_input, platform="antigravity")` 并写 `.trellis/.runtime/shell-tickets/<ts>-<hash>.json`（TTL 30s） | 固定 `{}`（不干预权限策略） |
| `inject-subagent-context.py` | `PreToolUse` (`invoke_subagent`) | 读取 `toolCall.args.TypeName` 与 `Prompt`；仅处理 `trellis-implement` / `trellis-check` / `trellis-research`；从 `Prompt` 首行 `Active task: <path>` 或 `resolve_active_task(..., platform="antigravity", allow_single_session_fallback=True)` 解析任务目录；复用字节预算截断（32KB/文件、64KB/制品、128KB/总量）与路径越界检查，生成带 `<!-- trellis-hook-injected -->` 标记的新 Prompt | `{"decision": "allow", "overwrite": {"Prompt": "<new_prompt>"}}` 或 `{}` |

### 3.3 子代理识别与防递归豁免

- 主会话向子代理派发的 Prompt 由 `inject-subagent-context.py` 注入 `<!-- trellis-hook-injected -->` 与角色标题（如 `# Implement Agent Task` / `# Check Agent Task` / `# Research Agent Task`）。
- `session-start.py` 与 `inject-workflow-state.py` 检查 `lastUserInput` 是否包含 `<!-- trellis-hook-injected -->` 或对应角色标记，命中时直接返回 `{}`，防止子代理会话被注入主会话的 `no_task` 或派发指引。
- `inject-subagent-context.py` 同时具备幂等保护：若原 `Prompt` 已包含 `<!-- trellis-hook-injected -->`，直接返回 `{}` 避免重复包裹。
- `.agents/agents/trellis-{implement,check}.md` 内置 `## Recursion Guard`，明确子代理禁止再派发 `trellis-implement` / `trellis-check`。

## 4. 自定义子代理定义（`.agents/agents/`）

3 个文件均使用 AGY 2.0 frontmatter：

```yaml
---
name: trellis-implement # / trellis-check / trellis-research
description: >-
  ...
model: inherit
mainAgent: false
subagent: true
---
```

- `trellis-implement.md`：包含 `## Recursion Guard`、`<!-- trellis-hook-injected -->` 双路径加载（缺失时从 `Active task: <path>` 或 `task.py current --source` 拉取 `implement.jsonl` 与任务制品）、禁止 `git commit/push/merge` 与任务状态修改、要求写入 `<task-path>/implementation-report.md`。
- `trellis-check.md`：包含 `## Recursion Guard`、双路径加载（`check.jsonl` + 任务制品）、自修复并验证、要求写入带 `mode: independent` / `agent: trellis-check` / `session` frontmatter 的 `<task-path>/check-report.md`（不伪造 `commit`）。
- `trellis-research.md`：包含双路径加载与严格写入边界（仅允许写 `{TASK_DIR}/research/*.md`），禁止改代码/spec/任务元数据，向主会话只返回文件路径与一行摘要。

## 5. `trellis-kit` 升级与 AGY 1.0 → 2.0 迁移设计

### 5.1 `trellis-kit/platforms/registry.json`

```json
"antigravity": {
  "name": "Antigravity",
  "configDir": ".agents",
  "sharedSkills": ".agents/skills",
  "capabilities": {
    "commands": false,
    "skills": true,
    "agents": true,
    "hooks": true,
    "settings": false
  },
  "paths": {
    "skills": ".agents/skills",
    "agents": ".agents/agents",
    "hooks": ".agents/hooks",
    "hooksConfig": ".agents/hooks.json"
  },
  "commandPrefix": "/"
}
```

### 5.2 `trellis-kit/manifest.json`

- 新增 `core` 组件：
  - `.trellis/scripts/common/active_task.py`
  - `.trellis/scripts/common/cli_adapter.py`
- 新增 `platform: "antigravity"` 组件：
  - `.agents/hooks.json`（标记 `"renderPythonCmd": true`）
  - `.agents/hooks/session-start.py`
  - `.agents/hooks/inject-workflow-state.py`
  - `.agents/hooks/inject-subagent-context.py`
  - `.agents/hooks/inject-shell-session-context.py`
  - `.agents/agents/trellis-implement.md`
  - `.agents/agents/trellis-check.md`
  - `.agents/agents/trellis-research.md`

### 5.3 `trellis-kit/apply.py` 迁移与清理顺序

当 `"antigravity"` 在 `platforms` 中时严格按以下三步执行：

1. **应用 kit 受管文件**：
   - 因 `sharedSkills == ".agents/skills"`，kit 技能直接写入 `.agents/skills/`（只写一次，与 `codex`/`pi`/`dsh` 共享）。
   - 带 `"renderPythonCmd": true` 的 `.agents/hooks.json` 在复制与冲突比对前先执行 `{{PYTHON_CMD}}` 渲染。
2. **迁出上游 1.0 技能（在复制 kit 之后、清理之前）**：
   - 扫描 `<target>/.agent/skills/` 下符合 `trellis-*` 且属于已知托管集合（`trellis-before-dev`、`trellis-brainstorm`、`trellis-break-loop`、`trellis-check`、`trellis-update-spec`、`trellis-channel`、`trellis-meta`、`trellis-session-insight`、`trellis-spec-bootstrap`、`trellis-start`、`trellis-continue`、`trellis-finish-work`、`trellis-task-state`、`trellis-api-e2e`）的目录。
   - 逐文件复制到 `<target>/.agents/skills/<name>/...`，跳过已存在于目标或已由本轮 kit 写入集合覆盖的路径，避免无 `--force` 升级时发生自冲突并保留 Board 覆盖或用户修改。
3. **保守清理 AGY 1.0 残留（在迁移完成之后）**：
   - 先校验 `<target>/.agent` 本身不是符号链接且解析路径在 `<target>` 内；所有子目录与文件操作同样校验真实路径落在 `<target>` 内，跳过符号链接文件。
   - 仅删除已知 Trellis workflow 文件：`.agent/workflows/start.md`、`.agent/workflows/continue.md`、`.agent/workflows/finish-work.md`。
   - 仅删除上述已知托管集合对应的 `.agent/skills/<name>/` 目录（且须确认其非 symlink、真实路径在 `<target>/.agent/skills` 内）。
   - 自底向上移除变为空的目录：`.agent/workflows` → `.agent/skills` → `.agent`。
   - 若 `<target>/.trellis/.template-hashes.json` 存在且为包含 `hashes` 对象的合法 JSON，移除本次已清理的 `.agent/...` 键并保持原格式与尾换行（失败仅警告，不破坏主流程）。
   - `--dry-run` 仅打印 `would migrate` / `would remove` / `would prune`，不做任何写入或删除。

### 5.4 `trellis-kit/build_overlay.py`

保持 `.trellis/` core 文件强校验同步；对源仓库不存在、但 `overlay/` 已存在的 gitignored 平台目录文件（`.claude/`、`.codex/`、`.opencode/`、`.agents/hooks*`、`.agents/agents/`），打印跳过计数而非中止，确保在无本地平台目录的仓库上可正常重新生成 overlay。

## 6. 跨层探测、分发与核心脚本对齐

- **`.trellis/scripts/common/active_task.py`**：
  - `_KNOWN_PLATFORMS` 新增 `"antigravity"`。
  - `TASK_SESSION_COMMANDS` 新增 `"create"`（使 `task.py create` 消费 `PreToolUse` 写入的 shell-ticket 自动绑定会话指针，与 `start`/`current`/`finish` 一致）。
- **`.trellis/scripts/common/task_store.py`**：
  - `_has_subagent_platform(repo_root)` 新增 AGY 2.0 探测：`(repo_root / ".agents" / "hooks.json").is_file() or (repo_root / ".agents" / "agents").is_dir()`。
  - **不**将 `.agents` 根目录加入 `_SUBAGENT_CONFIG_DIRS`，避免误伤仅含 `.agents/skills` 的 Codex inline 项目。
- **`.trellis/scripts/common/cli_adapter.py`**：
  - `CLIAdapter` 中 `antigravity` 面向 AGY 2.0（`config_dir_name` 返回 `.agents`，命令路径为 `.agents/skills/trellis-{name}/SKILL.md`）；`detect_platform` 优先检测 `.agents/hooks.json` / `.agents/agents`，并保留对存量 `.agent/workflows` 的回退识别。
- **`.trellis/workflow.md`**：
  - 将 `Antigravity` 从 5 处 `[codex-inline, Kilo, Antigravity, Devin, DeepSeek Harness]` 移入 sub-agent 分发平台组。
  - 在 Phase 2 派发协议说明中补充 Antigravity 使用 `invoke_subagent`（`TypeName: trellis-implement` / `trellis-check` / `trellis-research`）及 `Active task: <path>` 首行约束。
- **`packages/shared/trellis-agent-tools.js` & `packages/desktop/src-tauri/src/agent/trellis_cli.rs`**：
  - `antigravity` 探测路径更新为 `['.agents/hooks.json', '.agent/workflows', '.agent/skills']`（新老双识别，无碰撞）。
  - `TRELLIS_AGENT_SKILL_TARGETS` 中将 `'antigravity'` 加入 `agents-shared`（`root: '.agents/skills'`，`presencePaths: ['.agents', '.codex', '.pi', '.dsh']`），同时保留 `id: 'antigravity'`（`root: '.agent/skills'`，`presencePaths: ['.agent']`）以兼容存量 1.0 项目（与 `dsh` 同构）。

## 7. 兼容性、风险与回滚

- **混装场景（`antigravity` + `codex` / `pi` / `dsh`）**：共享 `.agents/skills/` 只写一次不冲突；`.agents/hooks.json` 与 `.agents/agents/` 仅 `antigravity` 拥有；探测路径无交叉误判。
- **存量 AGY 1.0 用户**：桌面端探测与插件技能分发继续兼容 `.agent/`；通过 CLI 执行 `python trellis-kit/apply.py --target <repo> --force --platform antigravity` 可原地无损升级。
- **Hook 严格 protojson 风险**：任何额外顶层键都会导致 AGY 2.0 丢弃输出，因此测试将严格断言输出 JSON 键集合与类型。
- **回滚方案**：无服务端 API、数据库或桌面协议变更；全部改动位于 `trellis-kit/`、`.trellis/`、`packages/shared/`、`packages/desktop/src-tauri/` 及对应测试，可按提交粒度安全回退。
