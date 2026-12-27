# PRD: 适配 Antigravity 2.0 模板、Hooks 与子代理分发

## 背景

当前 `trellis-board` 对 Antigravity 平台的模板生成、技能分发、平台探测和工作流路由全部面向 **AGY 1.0**（`.agent/workflows` + `.agent/skills`，无生命周期 Hooks，无子代理定义，inline 执行模式）。上游 `@mindfoldhq/trellis@0.6.17` 同样仅输出 AGY 1.0 文件结构。

随着用户切换至 **AGY 2.0**，旧模板存在以下问题：

1. `.agent/workflows/*.md` 已被弃用，统一由 `SKILL.md` 承担（原生支持 `/<name>` 斜杠命令和语义触发）。
2. 工作区自定义根目录标准化为 `.agents/`，与 `.agent/` 并存同名技能易冲突并触发迁移提示。
3. AGY 2.0 已原生支持 `.agents/hooks.json` 生命周期 Hooks 与 `.agents/agents/*.md` 自定义子代理，现有无 hook / inline 模式无法获得会话上下文自动注入、每轮 `<workflow-state>` 面包屑、会话身份桥接以及独立子代理 `implement` / `check` / `research` 分发能力。

## 目标

将现有 `antigravity` 平台直接升级适配至 AGY 2.0：

- 新初始化项目（含完整初始化与 Agent-only 初始化）获得完整可用的 `.agents/` AGY 2.0 工作区资产。
- 存量 AGY 1.0 项目可通过 `trellis-kit/apply.py` 就地无损升级，保留用户自定义文件并保留探测兼容。
- 打通 AGY 2.0 下的原生生命周期 Hooks 与 `invoke_subagent` 子代理分发闭环（含 `implement.jsonl` / `check.jsonl` 证据闭环）。

## 已确认的产品决策

1. **升级策略**：直接升级现有 `antigravity` 平台至 2.0，不新增独立平台 ID（如 `antigravity-v2`）。
2. **能力范围**：全量适配 AGY 2.0，涵盖统一 `.agents/skills/`、原生 `.agents/hooks.json`（`SessionStart`、`PreInvocation`、`PreToolUse`）、自定义 `.agents/agents/*.md`，并将 Antigravity 纳入 sub-agent 分发模式。
3. **AGY 1.0 清理与兼容**：初始化或应用 `trellis-kit`（`--platform antigravity`）时，迁移上游生成的 Trellis 1.0 技能到 `.agents/skills/`，清理上游残留的 Trellis `.agent/workflows/` 入口与重复 `.agent/skills/trellis-*` 目录及空父目录；严禁删除用户在 `.agent/` 下的自定义文件；同时保留对存量仅含 `.agent/` 项目的探测与插件技能分发兼容。

## 功能需求

### FR-1：技能目录与入口统一至 `.agents/skills/`

- AGY 2.0 不再依赖 `.agent/workflows/`，全部工作流入口与技能统一落盘于 `.agents/skills/<name>/SKILL.md`。
- 保留上游 `@mindfoldhq/trellis@0.6.17` 生成的全部内置技能（`trellis-before-dev`、`trellis-break-loop`、`trellis-update-spec`、`trellis-channel`、`trellis-meta`、`trellis-session-insight`、`trellis-spec-bootstrap`），并由 `trellis-kit` 覆盖/补充 Board 增强技能（`trellis-start`、`trellis-continue`、`trellis-finish-work`、`trellis-brainstorm`、`trellis-check`、`trellis-task-state`、`trellis-api-e2e`）。
- 与 `codex` / `pi` / `dsh` 共存时，共享 `.agents/skills/` 根只写一次、内容一致，不互相覆盖冲突。

### FR-2：AGY 2.0 原生生命周期 Hooks

在 `.agents/hooks.json` 与 `.agents/hooks/` 下提供并启用以下 Hook 能力，严格遵循 AGY 2.0 的 camelCase protojson 输入/输出协议：

- **`SessionStart`**：会话启动时注入紧凑 Trellis 会话上下文与首次回复提示；子代理会话自动豁免。
- **`PreInvocation`**：每轮用户消息首次模型调用时注入 `<workflow-state>` 面包屑；同一轮次后续工具回调不重复注入；支持 `no-trellis` 跳过关键词；子代理会话自动豁免。
- **`PreToolUse`（`run_command`）**：在执行 `task.py create/start/current/finish` 前写入短时会话票据（shell-ticket），使 `task.py` 能够自动识别 AGY 2.0 会话的 `conversationId`。
- **`PreToolUse`（`invoke_subagent`）**：当调度 `trellis-implement` / `trellis-check` / `trellis-research` 子代理时，自动注入对应 JSONL 上下文与任务制品（`prd.md`、`design.md`、`implement.md`）并改写 `Prompt`。

### FR-3：自定义子代理与工作流升级

- 在 `.agents/agents/` 下提供 `trellis-implement.md`、`trellis-check.md`、`trellis-research.md`，符合 AGY 2.0 自定义子代理规范，包含防递归守卫及 hook 未生效时的拉取回退协议。
- 将 Antigravity 纳入 sub-agent 分发工作流，支持通过 `task.py create` 自动生成空的 `implement.jsonl` / `check.jsonl` 并在主会话通过 `invoke_subagent` 调度独立子代理完成实现、检查与调研（含 `implementation-report.md`、`check-report.md`、`research/*.md`）。
- 更新核心脚本以识别 AGY 2.0 平台标识、路径与 `task.py create` 会话票据。

### FR-4：AGY 1.0 迁移清理与安全边界

- 对已选择的 `antigravity` 平台执行迁移时：
  - 将目标项目 `.agent/skills/` 中已存在的上游 Trellis 技能迁出至 `.agents/skills/`（目标文件已存在时不覆盖，避免抹掉 Board 增强技能或用户定制）。
  - 仅删除已知 Trellis 托管的 `.agent/workflows/{start,continue,finish-work}.md` 与 `.agent/skills/trellis-*` 目录。
  - 若 `.agent/workflows`、`.agent/skills`、`.agent` 变为空目录，则逐级清理空目录。
  - 若存在 `.trellis/.template-hashes.json`，同步移除已删除 `.agent/` 路径对应的旧哈希条目。
  - **严禁**删除 `.agent/` 下非 Trellis 托管的用户自定义 workflow 或 skill 文件。
- 支持 `--dry-run` 模式预览全部迁移与清理动作，不改动磁盘。

### FR-5：跨端探测与插件技能分发兼容

- 桌面端与共享工具目录能够准确识别 AGY 2.0 项目（`.agents/hooks.json`）及存量 AGY 1.0 项目（`.agent/workflows`、`.agent/skills`），且不与仅含 `.agents/skills` 的 `codex` / `pi` / `dsh` 项目误判碰撞。
- 服务端插件技能分发支持将受管技能同步到 `.agents/skills`（AGY 2.0）以及存量 AGY 1.0 的 `.agent/skills`。

### FR-6：跨平台可用性

- `.agents/hooks.json` 与全部 Python Hook 脚本在 Windows（`cmd /c`、`python`、UTF-8 stdio、隐藏子进程控制台）和 macOS/Linux（`sh -c`、`python3`）下均可正常运行。
- `trellis-kit` 中新增的所有文件保持 UTF-8 文本格式，可被桌面端构建流程正常内嵌进单文件 EXE。

## 非目标（Non-Goals）

- 不修改或 fork 上游 `@mindfoldhq/trellis@0.6.17` npm 包。
- 不修改服务端分发的 `packages/server/templates/workspace/workspace-template.zip`（其为 opencode/codex 模板归档）。
- 不在客户端 UI 新增第二个 Antigravity 选项。
- 不在后台静默自动重跑存量已接入 AGY 1.0 项目的初始化流程（用户可按需通过 `trellis-kit/apply.py --force --platform antigravity` 就地升级）。

## 验收标准

- **AC-1（新项目与 Agent-only 初始化）**：对包含上游 1.0 `.agent/` 产物的仓库运行 `apply.py --target <repo> --force --platform antigravity` 后：
  - `.agents/skills/` 同时包含上游 7 个非覆盖技能与 Board 增强技能（共完整技能集合）。
  - `.agents/hooks.json`、4 个 `.agents/hooks/*.py`、3 个 `.agents/agents/*.md` 均已落盘且内容与 overlay 一致（`hooks.json` 完成 Python 命令渲染）。
  - `.agent/workflows/{start,continue,finish-work}.md` 与 `.agent/skills/trellis-*` 已清理，空目录已移除，`.trellis/.template-hashes.json` 中无对应已删路径残留。
- **AC-2（用户自定义文件安全）**：若目标仓库 `.agent/workflows/my-custom.md` 或 `.agent/skills/my-skill/SKILL.md` 存在，升级后这些文件原样保留且非空父目录保留；`--dry-run` 不修改任何文件。
- **AC-3（Hooks protojson 协议）**：
  - `SessionStart` 返回合法 `injectSteps[0].systemMessage.systemMessage`；子代理会话返回 `{}`。
  - `PreInvocation` 在 `invocationNum == 0` 注入 `<workflow-state>` 面包屑；`invocationNum > 0`、含 `no-trellis` 关键词或子代理会话均返回 `{}`。
  - `PreToolUse`（`run_command`）执行 `task.py create/start/current/finish` 时正确写入包含 `antigravity_<conversationId>` 的 shell-ticket 并返回 `{}`；非 `task.py` 命令不写票据。
  - `PreToolUse`（`invoke_subagent`）调度 `trellis-implement` / `trellis-check` / `trellis-research` 时返回合法 `{"decision": "allow", "overwrite": {"Prompt": "..."}}` 且包含 `<!-- trellis-hook-injected -->` 标记与对应上下文；其他子代理类型返回 `{}`。
- **AC-4（Sub-agent 与 JSONL 闭环）**：在仅含 AGY 2.0 标志（`.agents/hooks.json` 或 `.agents/agents/`）的仓库执行 `task.py create` 会创建空的 `implement.jsonl` 和 `check.jsonl`；在仅含 `.agents/skills/` 的仓库不会误判为 AGY 2.0。
- **AC-5（探测与插件分发隔离）**：
  - `detectTrellisAgentTools` / Rust `detect_agent_tools` 可识别 `.agents/hooks.json` 与存量 `.agent/workflows`、`.agent/skills` 为 `antigravity`，且 `.agents/skills/...` 不会误判为 `antigravity`。
  - `agent-skill-service` 对仅 `.agents/`（2.0）与仅 `.agent/`（1.0）均能正确分发受管技能。
- **AC-6（overlay 与打包一致性）**：`trellis-kit/manifest.json` 声明的所有受管文件均存在于 `trellis-kit/overlay/` 且与仓库源码字节一致；所有新增文件为 UTF-8 文本，可随 `build.rs` 内嵌。
- **AC-7（回归验证全绿）**：Node 测试（含 `trellis-kit`、`shared`、`server`）及桌面端 Rust `fmt`、`clippy`、`cargo test` 全部通过。
