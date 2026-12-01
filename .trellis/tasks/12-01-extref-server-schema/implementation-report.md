# Implementation Report: 12-01-extref-server-schema

## Summary

服务端新增 `task_external_ref`（schema v21），把 `task.json.meta.external` 派生成可查询、可仲裁的
关联事实；`namespace`/`ref` 全程不透明，平台不感知 provider。

## Changed Files

- `packages/server/database-sql/v21.js`（新增）：表与索引定义。
- `packages/server/database-sql/index.js`、`packages/server/database-migrations.js`、`packages/server/database.js`：
  版本 21 接入。
- `packages/server/team/external-refs/derive.js`（新增）：`deriveTaskExternalRefs` /
  `revokeTaskExternalRefs` / `externalEntriesOf` / `taskUidOf`。
- `packages/server/team/snapshot/apply.js`：`/task.json` 上传后派生、删除后撤销。
- `packages/server/test/external-refs-derive.test.js`（新增）+ 既有 schema 断言更新。
- `.trellis/spec/backend/desktop-realtime-sync.md`：派生契约。

## Verification

```
node --test packages/server/test/external-refs-derive.test.js   # 8 pass
node --test packages/server/test/*.test.js                      # 596 pass / 0 fail
```

## Follow-ups

- HTTP API、TTL 预占、全量重建 job 分别在 `extref-server-api` / `extref-reservation` / `extref-rollout`。
