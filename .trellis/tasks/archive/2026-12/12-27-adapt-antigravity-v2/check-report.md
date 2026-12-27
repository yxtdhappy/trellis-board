---
mode: independent
agent: trellis-check
session: f580bfff-36d9-468b-8272-2cff08867fc3
base: 06ce7bca867692bb3fc6124f8333ab7621c6d5aa
scope: .trellis/scripts/common/active_task.py,.trellis/scripts/common/cli_adapter.py,.trellis/scripts/common/task_store.py,.trellis/workflow.md,.trellis/spec/backend/desktop-agent-runtime.md,trellis-kit/README.md,trellis-kit/apply.py,trellis-kit/build_overlay.py,trellis-kit/manifest.json,trellis-kit/platforms/registry.json,trellis-kit/overlay/.agents,trellis-kit/overlay/.trellis,packages/shared/trellis-agent-tools.js,packages/shared/test/trellis-agent-tools.test.js,packages/server/test/agent-skill-service.test.js,packages/desktop/src-tauri/src/agent/trellis_cli.rs,packages/desktop/src-tauri/src/agent/trellis_cli/tests.rs,scripts/test/trellis-kit.test.js
diff: sha256:ebadcdef4242ccf774c701087c250750a571438a6fa16a4de9bde46c924b4e48
---
The main session runs `task.py stamp-check <task> --scope <paths>` after accepting this report. Do not invent a `commit` value.

## Check Complete

### Files Checked

- `.trellis/scripts/common/active_task.py`
- `.trellis/scripts/common/cli_adapter.py`
- `.trellis/scripts/common/task_store.py`
- `.trellis/workflow.md`
- `trellis-kit/platforms/registry.json`
- `trellis-kit/manifest.json`
- `trellis-kit/apply.py`
- `trellis-kit/build_overlay.py`
- `trellis-kit/README.md`
- `trellis-kit/overlay/.agents/hooks.json`
- `trellis-kit/overlay/.agents/hooks/session-start.py`
- `trellis-kit/overlay/.agents/hooks/inject-workflow-state.py`
- `trellis-kit/overlay/.agents/hooks/inject-shell-session-context.py`
- `trellis-kit/overlay/.agents/hooks/inject-subagent-context.py`
- `trellis-kit/overlay/.agents/agents/trellis-implement.md`
- `trellis-kit/overlay/.agents/agents/trellis-check.md`
- `trellis-kit/overlay/.agents/agents/trellis-research.md`
- `trellis-kit/overlay/.trellis/{workflow.md,scripts/common/{active_task,cli_adapter,task_store}.py}`
- `packages/shared/trellis-agent-tools.js`
- `packages/shared/test/trellis-agent-tools.test.js`
- `packages/desktop/src-tauri/src/agent/trellis_cli.rs`
- `packages/desktop/src-tauri/src/agent/trellis_cli/tests.rs`
- `packages/desktop/src-tauri/src/agent/onboarding.rs` (gitignore cross-check)
- `packages/desktop/src-tauri/build.rs` (UTF-8 / `__pycache__` cross-check)
- `packages/server/plugins/agent-skill-service.js`
- `packages/server/test/agent-skill-service.test.js`
- `scripts/test/trellis-kit.test.js`
- `.trellis/spec/backend/desktop-agent-runtime.md` (sync recommendation only)

### Issues Found and Fixed

None fixed in this independent audit (all findings below are non-trivial behavioral/ordering/doc-sync/hygiene items reported with exact `file:line` and repro evidence).

### Issues Not Fixed

1. **[HIGH] `trellis-kit/apply.py:84-112,153-204` — Symlink boundary escape when `target/.agent` is a symlink**
   - `migrate_legacy_antigravity_skills` and `cleanup_legacy_antigravity_files` only check `is_symlink()` on the leaf directories (`.agent/skills`, `.agent/workflows`, skill subdirs) and call `_is_within_dir(wf_path, workflows_root)` / `_is_within_dir(skill_dir, skills_root)`. If `target/.agent` itself is a symlink pointing outside `target`, both checks pass.
   - **Verified repro**: with `<repo>/.agent -> <outside_dir>`, running `apply.py --target <repo> --force --platform antigravity` exited `0` and **deleted `<outside_dir>/workflows/start.md`**.
   - **Suggested fix**: Check `(target / ".agent").is_symlink()` (and reject if true) plus verify `_is_within_dir(legacy_skills_root, target)`, `_is_within_dir(workflows_root, target)`, and `_is_within_dir(dest_root, target)` before migrating or deleting; also add `not file_path.is_symlink()` in the `removed_rel_paths` collection loop at line 181.

2. **[MEDIUM] `trellis-kit/apply.py:446-479` — Self-inflicted conflict when upgrading AGY 1.0 without `--force`**
   - `migrate_legacy_antigravity_skills` runs **before** applying kit manifest components. On an AGY 1.0 repo that has `.agent/skills/trellis-brainstorm/SKILL.md` and no `.agents/` directory yet, Step 1 copies the upstream 1.0 file into `.agents/skills/trellis-brainstorm/SKILL.md`, and Step 2 then fails comparing Board's overlay against the file Step 1 just wrote.
   - **Verified repro**: `apply.py --target <repo> --platform antigravity` (no `--force`) exited `1` with `conflict: .../.agents/skills/trellis-brainstorm/SKILL.md differs; re-run with --force`, leaving `.agents/skills/` partially populated without hooks/agents.
   - **Suggested fix**: Run `migrate_legacy_antigravity_skills` **after** applying kit components (or skip migrating destination paths owned by manifest components). Note that `design.md:153` originally prescribed migrating before copying, so align `design.md` if changing the order.

3. **[MEDIUM] `.trellis/scripts/common/cli_adapter.py:124-125,236-245,309-310` — Doc/code mismatch for legacy AGY 1.0 fallback**
   - `design.md:171` states `CLIAdapter` falls back to `.agent/` when `.agents/hooks.json` / `.agents/agents/` are absent, while `detect_platform` checks both AGY 2.0 and legacy `.agent/workflows/`.
   - Actual `CLIAdapter` unconditionally returns `.agents` and `.agents/skills/trellis-{name}/SKILL.md` (no `.agent/` fallback).
   - **Suggested fix**: Either implement the fallback in `CLIAdapter` (checking `project_root` markers) or update `design.md:171` to reflect unconditional AGY 2.0 paths.

4. **[LOW] `trellis-kit/__pycache__/` and `trellis-kit/overlay/.agents/hooks/__pycache__/` — Untracked `.pyc` artifacts**
   - `git status --short` reports untracked `__pycache__/` directories (including `session-start.cpython-314.pyc` etc. under `trellis-kit/overlay/.agents/hooks/__pycache__/`).
   - `packages/desktop/src-tauri/build.rs:189` skips `SKIP_KIT_DIRS = &["__pycache__", ".git"]`, so `build.rs` is not broken. However, `.gitignore` does not ignore `__pycache__/`, so staging blindly would commit binary `.pyc` files.
   - **Suggested fix**: Remove both `__pycache__/` directories before committing (and optionally avoid committing `.pyc` via `.gitignore` or `PYTHONDONTWRITEBYTECODE=1`).

5. **[LOW] Hardcoded `python3` in injected prompt prose and custom agent markdown**
   - `trellis-kit/overlay/.agents/hooks/session-start.py:214,300,383,474`, `trellis-kit/overlay/.agents/hooks/inject-subagent-context.py:397`, and `trellis-kit/overlay/.agents/agents/trellis-{implement,check,research}.md` instruct the model to run `python3 ./.trellis/scripts/...`.
   - `hooks.json` renders `{{PYTHON_CMD}}` (`python` on Windows, `python3` on Unix), whereas the prose commands are hardcoded `python3`, which may fail on Windows where only `python` exists or `python3` is the Store alias.

6. **[LOW] Test coverage gaps in `scripts/test/trellis-kit.test.js`**
   - `scripts/test/trellis-kit.test.js:701-740` writes a `create` shell-ticket and checks its JSON, then invokes `task.py create ... --no-start` (which skips `set_active_task` in `task_store.py:745`). End-to-end ticket consumption is verified only for `task.py start` + `task.py current`, not `task.py create` or `task.py finish`.
   - No automated test yet for: symlinked `target/.agent`, `TRELLIS_PYTHON` with spaces/Windows paths in `render_json_python_cmd`, or `inject-subagent-context.py` byte-budget truncation / path-traversal rejection.

7. **[LOW] Minor hook hygiene notes**
   - `trellis-kit/overlay/.agents/hooks/inject-shell-session-context.py:160-161`: `_has_context_identity` checks top-level keys only (unlike `active_task.resolve_context_key`, which also checks nested keys). Acceptable for AGY 2.0 protojson where `conversationId` is top-level.
   - `trellis-kit/overlay/.agents/hooks/inject-shell-session-context.py:190`: ticket write uses direct `write_text` rather than atomic temp+rename (low risk: 30s TTL, reader tolerates malformed JSON).
   - `trellis-kit/overlay/.agents/hooks/session-start.py:279-280` & `inject-workflow-state.py:182-184`: `_resolve_task_dir` / `_get_active_task` accept absolute `task_path` without calling `resolve_task_ref` containment check (unlike `inject-subagent-context.py:513-536`).
   - `trellis-kit/overlay/.agents/hooks/inject-subagent-context.py:329-344`: `_materialize_artifact` lacks the `_is_binary_content` guard used by `_materialize_file`.

### Spec Sync Recommendation (do not edit in check phase)

- `.trellis/spec/backend/desktop-agent-runtime.md` Section 6 ("快速初始化编码 Agent"): **recommend a minimal 2–3 bullet sync note** recording:
  1. `antigravity` detection matches `.agents/hooks.json` (AGY 2.0) or legacy `.agent/workflows` / `.agent/skills` and must NOT match bare `.agents/` or `.agents/skills/` (shared with `codex`/`pi`/`dsh`).
  2. `trellis-kit/apply.py` renders `{{PYTHON_CMD}}` in `.agents/hooks.json` (from `TRELLIS_PYTHON` or platform default), migrates known upstream `.agent/skills/trellis-*` files without overwriting existing files, and prunes only known Trellis 1.0 `.agent/` entries (preserving custom user files).
  3. `TRELLIS_AGENT_SKILL_TARGETS` includes `antigravity` under `agents-shared` (`.agents/skills`) while retaining the legacy `.agent/skills` target.

### Area-by-Area Audit Matrix

| Area | Status | Notes |
| --- | --- | --- |
| AGY 2.0 protojson (`SessionStart`) | PASS | Emits `injectSteps[0].systemMessage.systemMessage` or `{}`; subagent & env skips return `{}`. |
| AGY 2.0 protojson (`PreInvocation`) | PASS | Gates on `invocationNum == 0` (rejects `bool` and `!= 0`), handles `no-trellis`, subagent exemption, protojson default omission. |
| AGY 2.0 protojson (`PreToolUse/run_command`) | PASS | Reads `toolCall.args.CommandLine`, bridges `create/start/current/finish` into shell-tickets, always emits `{}`. |
| AGY 2.0 protojson (`PreToolUse/invoke_subagent`) | PASS | Returns `{"decision": "allow", "overwrite": {"Prompt": ...}}` or `{}`; idempotent marker guard + `resolve_task_ref` containment check. |
| Cross-layer consistency (`shared` / `desktop` / `server` / `.trellis` / `trellis-kit`) | PASS | `presencePaths` aligned (`.agents/hooks.json`, `.agent/workflows`, `.agent/skills`); bare `.agents/skills` does not trigger AGY detection or JSONL creation; `agents-shared` includes `antigravity` while legacy `.agent/skills` target remains; `onboarding.rs` already manages `/.agents/` in `.gitignore`. |
| Overlay core byte-for-byte parity | PASS | All 9 `core` components in `manifest.json` match `.trellis/` byte-for-byte. |
| `trellis-kit/overlay/.agents/` UTF-8 | PASS | All non-`__pycache__` files under `overlay/.agents/` decode cleanly as UTF-8. |
| `build_overlay.py` behavior | PASS | Preserves gitignored platform files missing in source repo while syncing core files. |

### Verification Results

- `node --test scripts/test/trellis-kit.test.js`: **PASS** (9 passed, 1 skipped Windows-only)
- `node --test packages/shared/test/trellis-agent-tools.test.js`: **PASS** (7 passed)
- `packages/server/test/agent-skill-service.test.js` (via `module.registerHooks` resolving `@trellis-board/shared/` without `node_modules`): **PASS** (7 passed)
- Overlay core parity & UTF-8 check (Python inline script): **PASS** (9/9 core files byte-identical, all `.agents/` files valid UTF-8)
- `apply.py` repro probes: **CONFIRMED** Issue #1 (symlink escape on `target/.agent`) and Issue #2 (conflict without `--force`)
- `yarn test`: **SKIPPED** (`node_modules` not installed in environment)
- `cargo fmt --check` / `cargo clippy --all-targets -- -D warnings` / `cargo test`: **SKIPPED** (`cargo` not installed in environment)

### Summary

Checked 28 files across `.trellis/`, `trellis-kit/`, `packages/shared/`, `packages/desktop/src-tauri/`, and `packages/server/`. Found 7 issues (1 High, 2 Medium, 4 Low), fixed 0 (audit-only per review policy), 7 open. AGY 2.0 protojson compliance, cross-layer detection/skill-target alignment, and core overlay parity all pass; recommend addressing Issues #1 (symlink check on `target/.agent`), #2 (migration ordering vs `--force`), #3 (`cli_adapter.py` vs `design.md`), and #4 (clean `__pycache__/`) before committing.