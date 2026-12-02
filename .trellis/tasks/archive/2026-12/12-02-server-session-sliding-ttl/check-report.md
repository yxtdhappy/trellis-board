---
mode: inline-self-check
agent: main-session
session: local
commit:
base: d9f6bca1bb205cf1f9ac7f1c959a56bac3aa8745
scope: .env.example,packages/server/config.js,packages/server/team/auth.js,packages/server/team/http/context.js,packages/server/team/http/routes/team.js,packages/server/test/team-session-ttl.test.js
diff: sha256:d86ac9bc8826524325082518494c2971ad07a9c014feb14c156394dd63465dc7
---
# Check Report

## Scope
- `packages/server/config.js`
- `packages/server/team/auth.js`
- `packages/server/team/http/context.js`
- `packages/server/team/http/routes/team.js`
- `packages/server/test/team-session-ttl.test.js`
- `.env.example`

## Checks Run
1. `node --test packages/server/test/team-session-ttl.test.js packages/server/test/team-cookie.test.js packages/server/test/team-board-events.test.js packages/server/test/team-subpath-and-proxy.test.js packages/server/test/team-initial-admin.test.js` → **28/28 passed**
2. `npx oxfmt packages/server/config.js packages/server/team/auth.js packages/server/team/http/context.js packages/server/team/http/routes/team.js packages/server/test/team-session-ttl.test.js` → **formatted cleanly (0 diffs)**
3. Local API E2E against isolated `packages/server/index.js` instance → **passed** (see `api-e2e-report.md`)

## Spec Compliance
- ESM + `.js` relative imports preserved.
- `TRELLIS_BOARD_SESSION_TTL_HOURS` validated with `integerSetting` (1..8760).
- `sessionCookie` attributes unchanged; revoked/expired/disabled sessions cannot slide.
- Spec update review (Phase 3.3): no new architectural rule or pitfall introduced; no `.trellis/spec/` edits required.