---
mode: inline-self-check
agent: main-session
session: 01a22f3b-c46f-725f-82c6-9920233233e7
commit: ""
base: 492c7a64af54e3dec043d34d5606a6bbf6e2064a
scope: plugins/witops-core/provider.js,plugins/witops-core/links.js,plugins/witops-core/dispatch.js,plugins/witops-core/index.js,plugins/witops-core/panel/app.js,plugins/witops-core/panel/link-badge.js,plugins/witops-core/panel/index.html,plugins/witops-core/panel/team.html,plugins/witops-core/plugin.json,plugins/witops-core/README.md,plugins/witops-core/test/provider-links.test.js,plugins/witops-core/test/link-badge.test.js
diff: sha256:d2cf6b81f5c31e495ea7ed08f8b2751c0d4fc428e69609e59d86b2e750ddcc68
---
# Check Report: 12-01-extref-witops-provider

## Summary

PASS — WitOps provider 适配、links 三源、面板冲突/待同步徽标与建任务后 claim。

## Verification

- `node --test packages/server/test/*.test.js` → 610 pass / 0 fail
- `node scripts/test.mjs --scope=plugins` → 184 tests / 183 pass / 0 fail / 1 skipped
- `npx oxfmt --check <改动文件>` → clean