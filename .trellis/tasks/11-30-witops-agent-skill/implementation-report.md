# Implementation Report

## Scope

Implemented the cross-Agent `witops-workitem` skill and CLI, plus host-managed
installation into the seven product-supported Agent roots. This task does not
change the WitOps create protocol or the Team Board audit implementation.

## Files Changed

- `packages/shared/trellis-agent-tools.js`
- `packages/shared/trellis-agent-tools.d.ts`
- `packages/shared/test/trellis-agent-tools.test.js`
- `packages/server/plugins/agent-skill-service.js`
- `packages/server/plugins/protocol.js`
- `packages/server/plugins/sdk.js`
- `packages/server/plugins/supervisor.js`
- `packages/server/plugins/runtime.js`
- `packages/server/test/agent-skill-service.test.js`
- `packages/server/test/plugin-supervisor.test.js`
- `plugins/witops-core/agent-skill-sync.js`
- `plugins/witops-core/agent-skill/witops-workitem/**`
- `plugins/witops-core/index.js`
- `plugins/witops-core/plugin.json`
- `plugins/witops-core/README.md`
- `plugins/witops-core/test/agent-skill.test.js`
- `plugins/witops-core/test/agent-cli.test.js`
- `.trellis/spec/backend/plugin-runtime.md`
- `.trellis/spec/backend/plugin-testing.md`

## Decisions

- Added host RPC `agent-skills/reconcile`, guarded by `agent-skills:write`, and
  rejected it in team mode so a Team Board plugin cannot write server-side
  workspaces.
- Added shared physical-root mappings for Claude Code, Codex, OpenCode, Pi, OMP,
  Antigravity and DSH. Codex, Pi and DSH share `.agents/skills`; DSH also gets
  `.dsh/skills`.
- The plugin sends an in-memory file bundle to the host. The host validates
  paths and limits, writes each file atomically, and records provider/version/
  hashes in `.witops-managed.json`.
- Existing unmanaged directories, invalid markers, provider mismatches and any
  user-modified managed file are conflicts. They are never overwritten.
- The plugin awaits initial reconciliation before reporting startup complete,
  then reconciles on `repositories.changed`, repository add/remove and a
  five-minute timer.
- `repositories.changed` is now emitted when the runtime's repository
  id/path set changes.
- The CLI resolves the local discovery file, rejects non-loopback URLs, adds a
  request id to every call, maps the documented exit codes, and never prints or
  stores the local token.
- The skill uses the existing Trellis task workflow for local task creation. It
  computes the link key from `status.projects[].repositoryId` and the current
  task directory instead of introducing a second Trellis transaction.

## Verification

Passed:

- `node --test packages/shared/test/trellis-agent-tools.test.js`
- `node --test packages/server/test/agent-skill-service.test.js`
- `node --test packages/server/test/plugin-supervisor.test.js`
- `node --test packages/server/test/plugin-protocol.test.js packages/server/test/plugin-real-task.test.js`
- `node --test plugins/witops-core/test/agent-cli.test.js plugins/witops-core/test/agent-skill.test.js`
- `node --test plugins/witops-core/test/index.test.js`
- `node --test plugins/witops-core/test/team-view.test.js plugins/witops-core/test/team-routes.test.js plugins/witops-core/test/accounts-integration.test.js`
- `node --check` on the changed host, plugin and CLI modules.
- `yarn oxfmt --check` on changed source files.
- `git diff --check`.

The focused suites cover all CLI commands and exit codes, missing/disabled
plugin guidance, login guidance, non-loopback discovery rejection, all seven
Agent mappings, shared-root deduplication, startup/repository-event/timer
triggers, version updates, user-edit conflicts, path traversal, team-mode
rejection and real plugin startup installation.

## Remaining Risks

- An older Board host without `agent-skills/reconcile` causes reconciliation to
  fail visibly in status/logs; the rest of `witops-core` continues to run.
- Skill files live in each project, so users who copy a project without the
  corresponding Agent directory will not receive a platform-specific stub.
- No full repository test suite or build was run here; the main session owns the
  final cross-feature verification.
