---
mode: inline-self-check
agent: main-session
session: 3f9c1b26-8f2d-4a71-9d1e-2b6f0c5a7d34
base: 215f263e01622f87924b9a16d98fbee09ddf61e3
scope: packages/server/database-sql/v21.js,packages/server/database-sql/index.js,packages/server/database-migrations.js,packages/server/database.js,packages/server/team/external-refs/derive.js,packages/server/team/snapshot/apply.js,packages/server/test/external-refs-derive.test.js,packages/server/test/database.test.js,packages/server/test/database-v10.test.js,packages/server/test/plugin-store.test.js,packages/server/test/fixtures/database-v9-upgrade.js,.trellis/spec/backend/desktop-realtime-sync.md
diff: sha256:9ab3dca8b9c4887f5e0cd7374cac92e9b5cc1772ea54330d39210ba55c348744
---
# 检查报告：服务端外部引用表与派生索引（v21）

## 变更摘要

| 文件 | 变更 |
|---|---|
| `packages/server/database-sql/v21.js` | 新增 `task_external_ref` 表、两个部分唯一索引、项目/任务/预留索引 |
| `packages/server/database-sql/index.js` | `DATABASE_SCHEMA_VERSION = 21` 并导出 SQL |
| `packages/server/database-migrations.js` | `ensureV21Schema` |
| `packages/server/database.js` | 支持版本列表加 21，链路调用 `ensureV21Schema` |
| `packages/server/team/external-refs/derive.js` | 派生/撤销实现（先撤旧行再写新行） |
| `packages/server/team/snapshot/apply.js` | `task.json` 上传后派生，删除后撤销 |
| `packages/server/test/external-refs-derive.test.js` | 8 项用例 |
| `packages/server/test/{database,database-v10,plugin-store}.test.js`、`fixtures/database-v9-upgrade.js` | schema 版本断言 20 → 21 |
| `.trellis/spec/backend/desktop-realtime-sync.md` | 新增派生契约小节 |

## 验证

```
node --test packages/server/test/external-refs-derive.test.js   # 8 pass / 0 fail
node --test packages/server/test/*.test.js                      # 596 pass / 0 fail / 18.0s
```

## 过程中的修正

- 首版派生先插入后撤销，触发 `UNIQUE constraint failed: task_external_ref.task_uid, task_external_ref.namespace`；
  改为「先撤旧行 → 再按 entries 写入」，并用测试锁定「同任务换 ref」行为。
- schema 版本从 20 升到 21 后，6 个既有测试文件里的版本/表清单/备份名前缀断言需要同步更新，
  已逐个改为 21；`v12 回滚` 用例的触发器条件也从 `'20'` 改为 `'21'`。

## 结论

- 建表、派生、撤销、冲突标记、legacy 兜底全部有测试；文件无 `meta.external` 时不动库。
- 未做：全量重建 job（`materialize.js`）与 HTTP API，属 `extref-server-api` / `extref-rollout`。