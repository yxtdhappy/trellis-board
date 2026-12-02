---
mode: inline-self-check
agent: main-session
session: 01a22f3b-c46f-725f-82c6-9920233233e7
commit: ""
base: ""
scope: plugins/witops-core/provider.js,plugins/witops-core/links.js,plugins/witops-core/dispatch.js,plugins/witops-core/index.js,plugins/witops-core/panel/app.js,plugins/witops-core/panel/app.css,plugins/witops-core/plugin.json,plugins/witops-core/README.md,plugins/witops-core/test/provider-links.test.js
diff: ""
---
# Check Report: 12-01-extref-witops-provider

## Summary

PASS — WitOps provider 适配、links 三源、面板冲突/待同步徽标与建任务后 claim。

## Verification

- `node --test packages/server/test/*.test.js` → 610 pass / 0 fail
- `node scripts/test.mjs --scope=plugins` → 184 tests / 183 pass / 0 fail / 1 skipped
- `npx oxfmt --check <改动文件>` → clean
