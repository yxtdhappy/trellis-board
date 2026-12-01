# Implementation Report

## Scope

Implemented the `witops-create-api` child task: a protected local Agent API in `witops-core`, exact-route requirement/catalog/preview/create/operation/link endpoints, idempotent save-flow-verify state recovery, and Trellis `task.json.meta.witops` writeback.

This report covers only the API child. Skill/CLI installation, Team Board audit storage, and the 30-day retention implementation remain downstream tasks. Real WitOps contract verification is recorded in `api-e2e-report.md`.

## Files Changed

- `plugins/witops-core/create-workitems.js`
- `plugins/witops-core/witops-client.js`
- `plugins/witops-core/index.js`
- `plugins/witops-core/plugin.json`
- `plugins/witops-core/README.md`
- `plugins/witops-core/test/fixtures/witops-fixture.js`
- `plugins/witops-core/test/index.test.js`
- `packages/desktop/plugin-host/host.mjs`
- `packages/desktop/src-tauri/src/plugin_host.rs`
- `packages/desktop/test/plugin-host.test.js`
- `packages/server/plugins/protocol.js`
- `packages/server/plugins/sdk.js`
- `packages/server/plugins/supervisor.js`
- `packages/server/plugins/task-service.js`
- `packages/server/test/plugin-real-task.test.js`
- `.trellis/spec/backend/plugin-runtime.md`
- `.trellis/tasks/11-30-witops-create-api/research/*` (isolated real-host/E2E helpers and request fixtures)
- `.trellis/tasks/11-30-witops-create-api/api-e2e-report.md`

## Decisions

- Added exact routes under `/agent/*`; dynamic values use query parameters so the plugin SDK's exact route matching works consistently across hosts.
- Reused the plugin's existing WitOps session and `WitOpsClient`; Agent callers cannot supply passwords or WitOps tokens.
- Requirement context is resolved through `story/detail {id,type:3}` by `R...` code. Product/project mode, module, iteration, priority, assignee, and dates are derived from the story; explicit user fields override derived fields.
- Task and Bug payloads follow the verified `task/save` and `bug/save` shapes. Product Bugs use `flag=2`; project Bugs use `flag=1`, `projectId`, `projectModuleId`, `storyId`, and `sourceType=1`.
- Added `payloadHash`/`idempotencyKey` preflight and a persistent state machine covering `prepared`, `saving`, `saveUnknown`, `saved`, `flowStarting`, `flowStartUnknown`, `flowStartFailed`, `flowStarted`, `verifyPending`, `completed`, and `failed`.
- Added verification through `nodeTask/detail`, including code and story linkage checks. Task saves that return only an internal id are verified with `{id:savedId,type:4}`. Platform success with writeback failure becomes `linkPending`.
- Bug reason discovery uses `systemConfig/query {configType:0,enabled:true}` and preserves parent/child levels; it no longer mislabels `bugCategory` as the defect reason.
- Added `ctx.tasks.updateMeta` across protocol, SDK, supervisor, and task service. `meta.witops` is merged atomically and conflicting platform identity fields are rejected.
- Added a per-host Agent API token and loopback `plugin-agent-api.json` discovery file. The host validates Bearer token, loopback Host, and optional Origin, then forwards `x-request-id`.
- Added stage logging with requestId, endpoint, kind, stage, result, status, upstream code, duration, and a truncated idempotency prefix. Request bodies, attachments, passwords, WitOps tokens, cookies, and Authorization values are not logged.

## Verification

Passed:

- `node --test plugins/witops-core/test/index.test.js` — 55 passed after the final real-contract and independent-check fixes.
- `node --test --test-name-pattern="按需求号读取详情|task/save 未返回业务编号|Agent API：状态" plugins/witops-core/test/index.test.js` — focused regressions passed.
- `node --test plugins/witops-core/test/index.test.js plugins/witops-core/test/team-view.test.js plugins/witops-core/test/team-routes.test.js plugins/witops-core/test/accounts-integration.test.js` — 71 passed.
- `node --test packages/desktop/test/plugin-host.test.js` — 4 passed.
- `node --test packages/server/test/plugin-real-task.test.js` — 3 passed, 1 platform skip.
- `node --test packages/server/test/plugin-protocol.test.js packages/server/test/plugin-supervisor.test.js` — 25 passed.
- `node --check` on the changed JavaScript modules and tests.
- `yarn oxfmt --check` on changed JavaScript/JSON/Markdown files.
- `git diff --check`.

Real WitOps E2E passed with four authorized `[Trellis Agent E2E]` records:

- Product task `T173965`
- Project task `T173966`
- Product Bug `B72944`
- Project Bug `B72945`

Each record started the expected flow, passed `nodeTask/detail` field/story verification, and wrote `task.json.meta.witops.syncStatus=linked` to an isolated temporary Trellis repo. No duplicate was created on idempotent retry. See `api-e2e-report.md`.

No full build, Cargo test, Cargo build, Tauri build, final code commit, or archive was run.

## Remaining Risks / Follow-ups

- Team Board audit upload and 30-day retention are intentionally downstream (`11-30-witops-agent-audit`). This report only supplies requestId and safe stage metadata.
- Cross-Agent skill/CLI distribution is intentionally downstream (`11-30-witops-agent-skill`).
- Real records are intentionally retained per user authorization.
- The main session owns task state, final checks, and commit evidence; this report is not archive or final-code-commit authorization.
