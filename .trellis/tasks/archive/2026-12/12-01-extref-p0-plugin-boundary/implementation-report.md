# Implementation Report: 12-01-extref-p0-plugin-boundary

## Summary

按 `prd.md` R10 收窄插件能力边界：`ctx.store` 增加单插件配额、`ctx.tasks.list` 改为显式 scope、
`ctx.tasks.updateMeta` 加键白名单与 `meta.external` 形状校验、宿主对 `scope:'all'` 加 `tasks:read:all`
门禁与审计。`ctx.env` 一项经核查无需新增机制：子进程环境本就是 `minimalEnvironment()` 白名单
（`packages/server/plugins/supervisor.js:774`），改为回归用例锁住。

## Changed Files

- `packages/server/plugins/protocol.js`：新增 `STORE_QUOTA_EXCEEDED = 1011`。
- `packages/server/plugins/store.js`：`createPluginStore` 接受 `quotaBytes` / `quotaKeys`（默认 5MB / 1000），
  `setState` 先算增量（`LENGTH(CAST(value AS BLOB))`）再校验，超限抛 1011，已有数据不受影响。
- `packages/server/plugins/task-service.js`：`ALLOWED_META_KEYS = ['external','agent']`（`witops` 走原有独立分支），
  `assertExternalMeta()` 校验数组与 `{namespace, ref}`；`list` 在既无 `repositoryId` 又无 `scope:'all'` 时抛参数错误。
- `packages/server/plugins/supervisor.js`：`task/list` 的 `scope:'all'` 需要 `tasks:read:all`，通过后写
  `task_list_all` 审计，拒绝时写 `permission_denied`。
- 插件侧：`plugins/witops-core/links.js`、`plugins/scenario-copilot/index.js`、`plugins/acp-dispatch/index.js`、
  `plugins/witops-workbench/index.js` 显式 `scope:'all'`；三个 tracked `plugin.json` 增 `tasks:read:all`。
- `packages/test-support/fixtures/plugins/echo/*`：fixture 同步新契约。
- `packages/server/test/plugin-boundary.test.js`（新增）：7 项用例覆盖 env 白名单、store 两种配额、
  list scope、updateMeta 白名单与 `external` 形状、supervisor 权限门禁与审计、manifest 一致性。
- `.trellis/spec/backend/plugin-runtime.md`：能力清单与 §5 任务写入契约更新。

## Verification

```
node --test packages/server/test/plugin-boundary.test.js   # 7 pass / 0 fail
node --test packages/server/test/*.test.js                 # 588 pass / 0 fail
node scripts/test.mjs --scope=plugins                      # 178 pass / 0 fail / 1 skipped
npx oxfmt --check <9 files>                                # clean
```

## Follow-ups

- `ctx.secrets` 的 `process.env` 回退保留（回退面=子进程最小环境，非越权），后续任务再评估。
- `plugins/witops-workbench/*` 仅存在于嵌套 `plugins/` 仓库，主仓库不跟踪；本次改动已落盘但需在该仓库单独提交。
