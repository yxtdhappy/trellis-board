## Implementation Complete

### Files Modified
- `.trellis/scripts/common/active_task.py` — Added `("opencode", ("OPENCODE_SESSION_ID",))` to `_ENV_SESSION_KEYS` after `dsh` with `v2.6.7` verification comment.
- `.trellis/scripts/common/cli_adapter.py` — Updated OpenCode `build_run_command` to emit `--auto`, `--session`, lowercase `--log-level debug --print-logs --standalone`; updated `supports_session_id_on_create` to include `"opencode"` and updated docstrings/comments.
- `trellis-kit/overlay/.trellis/scripts/common/active_task.py` — Synced byte-identically from `.trellis/scripts/common/active_task.py` via `build_overlay.py`.
- `trellis-kit/overlay/.trellis/scripts/common/cli_adapter.py` — Synced byte-identically from `.trellis/scripts/common/cli_adapter.py` via `build_overlay.py`.
- `trellis-kit/overlay/.opencode/plugins/inject-subagent-context.js` — Supported V2 `shell` / `subagent` tool names and `args.agent` alongside V1 `bash` / `task` / `subagent_type`, added `<!-- trellis-hook-injected -->` idempotency guard, and updated comments/debug logs.
- `trellis-kit/overlay/.opencode/lib/trellis-context.js` — Fixed non-Windows `PYTHON_CMD` to `"python3"`, added `process.env.OPENCODE_SESSION_ID` fallback in `getContextKey()`, and updated stale OpenCode 1.x comment.
- `trellis-kit/overlay/.opencode/lib/session-utils.js` — Fixed non-Windows `PYTHON_CMD` to `"python3"`, changed `/trellis:finish-work` to `/trellis/finish-work`, and removed unused V1 session-marker/SDK dead code (`getTrellisMetadata`, `markPartAsSessionStart`, `hasSessionStartMarker`, `hasInjectedTrellisContext`, `hasPersistedInjectedContext`, `markContextInjected`).
- `trellis-kit/overlay/.opencode/lib/context-visibility.js` — Updated `prependEphemeralText` to clone and prepend `{ type: "text", text }` on V2 `{ role, content }` messages (preserving V1 `parts` fallback), and removed unused V1 exports (`insertSyntheticTextPart`, `MESSAGES_TRANSFORM_HOOK`, `platformInputFromMessages`) and their private helpers.
- `trellis-kit/overlay/.opencode/package.json` — Created with `@opencode/plugin: ^2.6.0` (replacing V1 `@opencode-ai/plugin`).
- `trellis-kit/overlay/.opencode/agents/trellis-implement.md` — Created with native V2 `permissions` array (`read`, `edit`, `shell`, `glob`, `grep`, `mcp__exa__*`) and exact template body.
- `trellis-kit/overlay/.opencode/agents/trellis-check.md` — Created with native V2 `permissions` array (`read`, `edit`, `shell`, `glob`, `grep`, `mcp__exa__*`) and exact template body.
- `trellis-kit/overlay/.opencode/agents/trellis-research.md` — Created with native V2 `permissions` array (including `mcp__chrome-devtools__*`) and exact template body.
- `trellis-kit/manifest.json` — Registered `opencode-package-json`, `opencode-agent-implement`, `opencode-agent-check`, and `opencode-agent-research`.
- `trellis-kit/platforms/registry.json` — Enabled `capabilities.agents: true`, `capabilities.hooks: true`, added `paths.agents` and `paths.plugins`, and changed `commandPrefix` to `"/trellis/"`.
- `plugins/acp-dispatch/server/services/generic-dispatch.js` — Exported `resolveCommandArgs`.
- `plugins/acp-dispatch/server/services/dispatch.js` — Captured `explicitCommand` before `ensureCommand()` and passed `resolveCommandArgs(...)` into `AcpClient`.
- `packages/server/templates/workspace/workspace-template.zip` — Rebuilt deterministically as `0.6.16-template-3` with V2 `.opencode/{plugins,lib,agents,package.json}`, updated `.opencode/commands/trellis/start.md`, and bumped `template-manifest.json`.
- `packages/server/templates/workspace/manifest.json` — Bumped version to `0.6.16-template-3`, updated `createdAt` (`2026-12-28T03:18:29Z`), `sha256` (`e91149c4e6fca5be5c0a2ef3042c30699b569d5fc3a3aaef505237ef0b42d57c`), `bytes` (`435600`), `entryCount` (`220`), `fileCount` (`162`), and per-file SHA-256 map.
- `packages/server/templates/workspace/README.md` — Updated revision reference from `0.6.16-template-2` to `0.6.16-template-3`.
- `scripts/test/trellis-kit.test.js` — Added tests covering V2 `shell`/`subagent` hooks, idempotency, V1 compatibility, `session.context`, `prependEphemeralText` V2 `content` cloning, `OPENCODE_SESSION_ID` cross-runtime parity, `cli_adapter.py` V2 flags, `apply.py --platform opencode` assets, and `registry.json` metadata.
- `plugins/acp-dispatch/test/index.test.js` — Added test verifying zero-config PATH discovery spawns `opencode` with `['acp']` and explicit `args` are preserved.
- `packages/server/test/team-workspace-template.test.js` — Updated version assertions to `0.6.16-template-3` and added archive checks for V2 OpenCode plugins, agents, `package.json`, and `start.md`.

### Implementation Summary
1. Updated `.trellis/scripts/common/{active_task,cli_adapter}.py` for `OPENCODE_SESSION_ID` and OpenCode 2.0 `run` flags, and synced to `trellis-kit/overlay/.trellis/`.
2. Migrated `inject-subagent-context.js` to intercept V2 `shell` / `subagent` (`args.agent`) with idempotency and V1 fallback; fixed `PYTHON_CMD` and cleaned V1 dead code across `.opencode/lib/*.js`.
3. Added native V2 `.opencode/agents/trellis-*.md` and `.opencode/package.json` to `trellis-kit/overlay/.opencode/`, registered them in `trellis-kit/manifest.json`, and updated `trellis-kit/platforms/registry.json`.
4. Reused `resolveCommandArgs` in `plugins/acp-dispatch/server/services/dispatch.js` so zero-config `opencode` auto-discovery launches `['acp']`.
5. Rebuilt `packages/server/templates/workspace/workspace-template.zip` (`0.6.16-template-3`) with deterministic sorted entry order and recomputed `manifest.json` hashes.
6. Added targeted automated tests across `trellis-kit.test.js`, `acp-dispatch/test/index.test.js`, and `team-workspace-template.test.js`.

### Verification Results
- Overlay sync & drift check:
  - `python3 trellis-kit/build_overlay.py` — pass (`overlay: 41 files synced, 14 preserved`).
  - Byte comparison (`cmp -s`) for `active_task.py` and `cli_adapter.py` against `trellis-kit/overlay/.trellis/` — pass (`OVERLAY_MATCH_OK`).
  - Restored `trellis-kit/overlay/.agents/hooks.json` after noticing `build_overlay.py` overwrote its `{{PYTHON_CMD}}` template placeholder with the locally rendered `.agents/hooks.json`.
- `node --test scripts/test/trellis-kit.test.js`:
  - First run (before restoring `overlay/.agents/hooks.json`): 11/11 runnable passed, 1 skipped (Windows-only portable packaging).
  - Re-run (after restoring `overlay/.agents/hooks.json` with `{{PYTHON_CMD}}`): 10 pass, 1 skipped, 1 fail (`every manifest component matches the self-contained overlay` failed solely on pre-existing `antigravity-hooks-config overlay differs: .agents/hooks.json` because the repo's local `.agents/hooks.json` is rendered with `python3` while the overlay must keep `{{PYTHON_CMD}}`). Both new OpenCode 2.0 tests passed.
- `node --check` on all 11 modified JS files & `python3 -m py_compile` on core/overlay Python files — pass (`SYNTAX_OK`, `PY_COMPILE_OK`).
- Direct unit check of `resolveCommandArgs` (`plugins/acp-dispatch/server/services/generic-dispatch.js`) — pass (`RESOLVE_COMMAND_ARGS_OK`).
- Standalone Python integrity & V2 asset check on `packages/server/templates/workspace/workspace-template.zip` + `manifest.json` — pass (`ZIP_INTEGRITY_AND_V2_OK`).
- Live OpenCode `v2.6.7` smoke check (`apply.py --platform opencode` + `opencode --standalone --print-logs --log-level warn debug agents`): pass — all 3 plugins loaded cleanly without errors and all 3 `trellis-*` agents parsed with `mode= subagent` and list-typed V2 `permissions` (`SMOKE_AGENTS_OK: ['trellis-check', 'trellis-implement', 'trellis-research']`).
- `plugins/acp-dispatch/test/{index,generic-dispatch}.test.js`, `packages/server/test/team-workspace-template.test.js`, and `yarn test`: **skipped / blocked by environment** — `yarn` is not on PATH and `node_modules` (plus `.yarn/cache`) is absent in this workspace (`ERR_MODULE_NOT_FOUND` for `@trellis-board/test-support` and `cookie`; `node .yarn/releases/yarn-3.5.0.cjs test` reports `Couldn't find the node_modules state file`).

### Open Questions
- **`node_modules` not installed**: Install dependencies and run `yarn test`, `yarn node --test plugins/acp-dispatch/test/index.test.js plugins/acp-dispatch/test/generic-dispatch.test.js`, and `yarn node --test packages/server/test/team-workspace-template.test.js` in an environment with registry access to close AC-3, AC-4 (HTTP routes), and AC-7.
- **Pre-existing `renderPythonCmd` overlay drift**: `trellis-kit/build_overlay.py` overwrites `trellis-kit/overlay/.agents/hooks.json` (`{{PYTHON_CMD}}` placeholder) whenever `.agents/hooks.json` exists locally in rendered form, and `scripts/test/trellis-kit.test.js` line 412 does a raw byte comparison on `renderPythonCmd` components. Left untouched as unrelated to OpenCode 2.0 scope; worth fixing separately.
- **Optional `"type": "module"` in `.opencode/package.json`**: Node emits `[MODULE_TYPELESS_PACKAGE_JSON]` when importing `trellis-kit/overlay/.opencode/plugins/*.js` directly during tests because the new `.opencode/package.json` omits `"type": "module"`. Kept exact schema as requested (`{ "dependencies": { "@opencode/plugin": "^2.6.0" } }`).
- **Pre-existing unrelated dirty files preserved untouched**: `.gitignore`, `AGENTS.md`, `.trellis/tasks/archive/2026-12/12-27-adapt-antigravity-v2/.state-events.jsonl`.
