# Implementation Plan: Antigravity 2.0 适配

> 只有在用户显式确认 PRD / design / implement 并执行 `task.py start` 后，方可进入本清单实施。

## 实施顺序

### 1. `.trellis/` 核心脚本与工作流更新

- [ ] `.trellis/scripts/common/active_task.py`：`_KNOWN_PLATFORMS` 增加 `"antigravity"`；`TASK_SESSION_COMMANDS` 增加 `"create"`。
- [ ] `.trellis/scripts/common/task_store.py`：`_has_subagent_platform` 增加 AGY 2.0 探测（`.agents/hooks.json` 或 `.agents/agents/`），不以裸 `.agents/` 判定。
- [ ] `.trellis/scripts/common/cli_adapter.py`：适配 AGY 2.0 路径（`.agents`、`.agents/skills/trellis-{name}/SKILL.md`）与 `detect_platform` 优先规则，保留 `.agent/workflows` 回退兼容。
- [ ] `.trellis/workflow.md`：将 `Antigravity` 从 5 处 inline 组迁入 sub-agent 组，补充 `invoke_subagent` 派发说明。

### 2. `trellis-kit/` AGY 2.0 模板、注册表与迁移器

- [ ] `trellis-kit/platforms/registry.json`：升级 `antigravity` 配置至 `.agents`、`sharedSkills: ".agents/skills"`、`commands: false`、`agents: true`、`hooks: true`。
- [ ] 新增 `trellis-kit/overlay/.agents/hooks.json`（使用 `{{PYTHON_CMD}} ./hooks/*.py`）。
- [ ] 新增 4 个 Hook 脚本：
  - `trellis-kit/overlay/.agents/hooks/session-start.py`
  - `trellis-kit/overlay/.agents/hooks/inject-workflow-state.py`
  - `trellis-kit/overlay/.agents/hooks/inject-subagent-context.py`
  - `trellis-kit/overlay/.agents/hooks/inject-shell-session-context.py`
- [ ] 新增 3 个自定义子代理定义：
  - `trellis-kit/overlay/.agents/agents/trellis-implement.md`
  - `trellis-kit/overlay/.agents/agents/trellis-check.md`
  - `trellis-kit/overlay/.agents/agents/trellis-research.md`
- [ ] `trellis-kit/manifest.json`：补充 `active_task.py`、`cli_adapter.py` 为 `core` 组件，补充上述 8 个 `platform: "antigravity"` 组件（`hooks.json` 标记 `renderPythonCmd: true`）。
- [ ] `trellis-kit/apply.py`：实现 `hooks.json` `{{PYTHON_CMD}}` 渲染（含幂等冲突比较）、上游 `.agent/skills/trellis-*` 迁出到 `.agents/skills/`、Trellis 1.0 `.agent/` 残留保守清理与空目录回收、`.trellis/.template-hashes.json` 旧键清理及 `--dry-run` 支持。
- [ ] `trellis-kit/build_overlay.py`：容忍被 gitignore 的平台目录在源仓库不存在时保留已有 `overlay/`；同步 `.trellis/` core 文件至 `trellis-kit/overlay/`。
- [ ] `trellis-kit/README.md`：更新 Antigravity 技能根与 AGY 2.0 升级说明。

### 3. 跨端探测与分发

- [ ] `packages/shared/trellis-agent-tools.js`：更新 `antigravity.presencePaths` 为 `['.agents/hooks.json', '.agent/workflows', '.agent/skills']`；将 `'antigravity'` 加入 `TRELLIS_AGENT_SKILL_TARGETS` 的 `agents-shared` 目标并保留 `.agent/skills` 存量兼容。
- [ ] `packages/desktop/src-tauri/src/agent/trellis_cli.rs`：同步更新 `antigravity.presence_paths` 为 `&[".agents/hooks.json", ".agent/workflows", ".agent/skills"]`，保留 `gitignore_paths: &["/.agent/"]`。

### 4. 自动化测试更新与新增

- [ ] `scripts/test/trellis-kit.test.js`：
  - AGY 2.0 全量 apply（含 `hooks.json` 渲染与幂等复跑）。
  - 存量 AGY 1.0 迁移：上游非覆盖技能迁出、Board 覆盖优先、用户自定义 `.agent/` 文件保留、空目录回收、`.template-hashes.json` 旧键清理、`--dry-run` 无副作用。
  - 4 个 Hook 脚本 stdin/stdout protojson 契约测试（含 `invocationNum == 0` vs `> 0`、`no-trellis`、子代理豁免、`run_command` shell-ticket 覆盖 `create/start/current/finish`、`invoke_subagent` `overwrite.Prompt` 与预算/幂等保护）。
  - `_has_subagent_platform` 对 AGY 2.0（true）与仅 `.agents/skills` 的 Codex inline（false）区分。
- [ ] `packages/shared/test/trellis-agent-tools.test.js`：覆盖 `.agents/hooks.json` 探测、1.0 探测兼容、`.agents/skills` 不误判及 `TRELLIS_AGENT_SKILL_TARGETS` 断言。
- [ ] `packages/server/test/agent-skill-service.test.js`：覆盖纯 AGY 2.0（仅 `.agents/`）与存量 AGY 1.0（仅 `.agent/`）插件技能分发。
- [ ] `packages/desktop/src-tauri/src/agent/trellis_cli/tests.rs`（及必要时 `onboarding/tests.rs`）：验证 Rust `detect_agent_tools` 对 `.agents/hooks.json`、`.agent/workflows`、`.agent/skills` 的识别及 `.agents/skills` 不误判。

## 验证清单（全部代码改动完成后统一执行）

```bash
node --test scripts/test/trellis-kit.test.js
yarn test
cargo fmt --manifest-path packages/desktop/src-tauri/Cargo.toml --check
cargo clippy --manifest-path packages/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml
```

## 阶段审查门禁

1. **实施后检查（Phase 2.2）**：派发独立 `trellis-check` 子代理核对 PRD/design/implement 与跨层一致性，产出 `{TASK_DIR}/check-report.md`（`mode: independent`）。
2. **后端 API E2E（Phase 2.2.1）**：本次改动不涉及服务端 HTTP API 行为变化，在 `{TASK_DIR}/api-e2e-report.md` 记录 `not applicable` 及原因。
3. **Spec 同步（Phase 3.3）**：评估是否需要将 AGY 2.0 适配约束（`.agents/hooks.json` 探测、迁移清理契约）补充到 `.trellis/spec/backend/desktop-agent-runtime.md`。
4. **提交与归档（Phase 3.4-3.5）**：按 `stamp-check` → 工作提交（含任务目录）→ `set-commit` → `verify --strict` → `archive` → journal 流程收口。

## 回滚点

- 若任意一步验证失败或发现 protojson / 探测边界问题，可直接回退对应文件修改；本次无数据库迁移、无线上协议变更、无上游包改动。
