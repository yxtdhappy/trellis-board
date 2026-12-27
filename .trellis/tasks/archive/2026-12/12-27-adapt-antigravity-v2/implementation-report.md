## Implementation Complete

### Files Modified

#### `.trellis/` 核心脚本与工作流
- `.trellis/scripts/common/active_task.py` — `TASK_SESSION_COMMANDS` 新增 `"create"`，`_KNOWN_PLATFORMS` 新增 `"antigravity"`。
- `.trellis/scripts/common/task_store.py` — `_has_subagent_platform` 增加 AGY 2.0 判定（`.agents/hooks.json` 或 `.agents/agents/`），不以裸 `.agents/` 触发。
- `.trellis/scripts/common/cli_adapter.py` — `antigravity` 配置目录迁移至 `.agents`，命令路径指向 `.agents/skills/trellis-{name}/SKILL.md`，`detect_platform` 优先检测 AGY 2.0 并保留 `.agent/workflows` 兼容。
- `.trellis/workflow.md` — 将 `Antigravity` 从 5 处 inline 组迁入 sub-agent 分发组，补充 `invoke_subagent` 派发协议说明。

#### `trellis-kit/` 资产、注册表与迁移器
- `trellis-kit/platforms/registry.json` — `antigravity` 升级为 `configDir: ".agents"`、`sharedSkills: ".agents/skills"`、`commands: false`、`agents: true`、`hooks: true`。
- `trellis-kit/manifest.json` — 新增 `active_task.py` / `cli_adapter.py` core 组件，以及 8 个 `platform: "antigravity"` 组件（`hooks.json` 标记 `renderPythonCmd: true`）。
- `trellis-kit/apply.py` — 实现 `hooks.json` `{{PYTHON_CMD}}` 渲染与渲染后幂等比较、上游 `.agent/skills/trellis-*` 无覆盖迁出、Trellis 1.0 `.agent/` 残留保守清理、空目录回收、`.trellis/.template-hashes.json` 旧键清理及 `--dry-run` 支持。
- `trellis-kit/build_overlay.py` — 容忍被 gitignore 的平台目录在源仓库不存在时保留已有 `overlay/`；同步 `.trellis/` 核心文件到 `trellis-kit/overlay/`（11 synced, 40 preserved）。
- `trellis-kit/README.md` — 更新 Antigravity 2.0 技能根与自动迁移清理说明。
- 新增 `trellis-kit/overlay/.agents/hooks.json`
- 新增 `trellis-kit/overlay/.agents/hooks/session-start.py`
- 新增 `trellis-kit/overlay/.agents/hooks/inject-workflow-state.py`
- 新增 `trellis-kit/overlay/.agents/hooks/inject-subagent-context.py`
- 新增 `trellis-kit/overlay/.agents/hooks/inject-shell-session-context.py`
- 新增 `trellis-kit/overlay/.agents/agents/trellis-implement.md`
- 新增 `trellis-kit/overlay/.agents/agents/trellis-check.md`
- 新增 `trellis-kit/overlay/.agents/agents/trellis-research.md`
- 同步更新 `trellis-kit/overlay/.trellis/{workflow.md,scripts/common/{active_task,cli_adapter,task_store}.py}`（由 `build_overlay.py` 生成）。

#### 跨端探测与测试
- `packages/shared/trellis-agent-tools.js` — `antigravity.presencePaths` 更新为 `['.agents/hooks.json', '.agent/workflows', '.agent/skills']`；`TRELLIS_AGENT_SKILL_TARGETS` 中 `agents-shared` 加入 `'antigravity'`，并保留 `.agent/skills` 存量 1.0 兼容。
- `packages/desktop/src-tauri/src/agent/trellis_cli.rs` — 同步更新 `antigravity.presence_paths` 为 `&[".agents/hooks.json", ".agent/workflows", ".agent/skills"]`，保留 `gitignore_paths: &["/.agent/"]`。
- `scripts/test/trellis-kit.test.js` — 新增 AGY 2.0 迁移清理（含 `--dry-run`、自定义文件保留、空目录回收、旧哈希清理）、4 个 Hook 严格 protojson 契约与票据桥接/幂等保护、以及裸 `.agents/skills` 不误判 JSONL 的测试。
- `packages/shared/test/trellis-agent-tools.test.js` — 更新 `TRELLIS_AGENT_SKILL_TARGETS` 断言并新增 AGY 2.0/1.0 探测用例。
- `packages/server/test/agent-skill-service.test.js` — 新增纯 AGY 2.0 与存量 AGY 1.0 插件技能分发用例。
- `packages/desktop/src-tauri/src/agent/trellis_cli/tests.rs` — 补充 Rust `detect_agent_tools` 对裸 `.agents/skills`、`.agents/hooks.json` 与 `.agent/workflows` 的验证。

### Key Decisions
1. 保持 `.gitignore`、不强行 `git add -f` `.state-events.jsonl`，不扩大范围修改 `task.py` `_commit_start_state`（已取消暂存 `task.json`）。
2. `hooks.json` 使用 `{{PYTHON_CMD}} ./hooks/<script>.py`，由 `apply.py` 在落盘与冲突检查前按平台/环境变量 `TRELLIS_PYTHON` 安全渲染，确保跨平台可用且幂等。
3. 严禁把裸 `.agents/` 加入 `_SUBAGENT_CONFIG_DIRS` 或 `antigravity.presencePaths`，防止与 Codex inline / 共享 `.agents/skills/` 误判碰撞。

### Verification Results
- `PYTHONDONTWRITEBYTECODE=1 node --test scripts/test/trellis-kit.test.js`: **PASS** (9 passed, 1 skipped Windows-only; includes symlinked `.agent/` boundary & no-`--force` upgrade regressions)
- `node --test packages/shared/test/trellis-agent-tools.test.js`: **PASS** (7 passed)
- `packages/server/test/agent-skill-service.test.js` (via `module.registerHooks` mapping `@trellis-board/shared/` since `node_modules` is absent): **PASS** (7 passed)
- `python -m py_compile` (9 modified/new `.py` files): **PASS**
- `yarn test`: **SKIPPED** (环境未安装 `node_modules`，报 `Couldn't find the node_modules state file`)
- `cargo fmt --check` / `cargo clippy --all-targets -- -D warnings` / `cargo test`: **SKIPPED** (本机未安装 Rust/Cargo)

### Post-Audit Fixes (from `check-report.md`)
- **HIGH** `trellis-kit/apply.py`：在 `migrate_legacy_antigravity_skills` 与 `cleanup_legacy_antigravity_files` 中补充 `target/.agent` 非符号链接校验、全路径对 `target` 的 containment 校验，以及清理阶段跳过 symlink 文件。
- **MEDIUM** `trellis-kit/apply.py`：将上游技能迁出调整至 manifest 复制之后并跳过本轮已处理的 `written` 目标，消除无 `--force` 升级 AGY 1.0 仓库时的自冲突；同步更新 `design.md`。
- **MEDIUM** `design.md`：对齐 `cli_adapter.py` 实际行为说明（`CLIAdapter` 直接面向 AGY 2.0 `.agents/`，`detect_platform` 兼容回退 `.agent/workflows`）。
- **LOW** 清理未跟踪的 `trellis-kit/__pycache__/` 与 `trellis-kit/overlay/.agents/hooks/__pycache__/`。
- **Spec Sync** `.trellis/spec/backend/desktop-agent-runtime.md` 第 6 节补充 AGY 2.0 探测隔离、技能分发与 `apply.py` 迁移清理契约。
- **Deferred Low Items**：hook 文案与 agent markdown 中的 `python3` 示例、非 `start/current` 票据端到端用例、hook 原子写与 `_is_binary_content` 对齐（未在本次扩大改动范围）。

### Open Risks / Notes
- 需在已安装 `node_modules` 与 Rust 工具链的环境补跑 `yarn test` 与 `cargo fmt/clippy/test`。
- 本机 `task.py start` 因仓库 `.gitignore:92` 忽略 `.trellis/tasks/**/.state-events.jsonl` 记录了 `state_commit_failed`，且当前分支 `main` 与 `base_branch` 相同，归档/校验前需由用户确认处置方式。
