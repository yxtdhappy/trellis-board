---
mode: inline-self-check
agent: main-session
session: 1c2790d6-7ee5-4052-9709-f44d826b4e61
commit: ""
base: b800496957a51747c306ab2e6bc8fd2a53d48d34
scope: packages/server/team/task-index/index-write.js,packages/server/team/task-index/query.js,packages/server/test/team-task-index-v10.test.js,packages/server/test/team-gitless-http.test.js
diff: sha256:58b3cd20ddec11bfa4d66323923006925976fab8cc5d8e9d97cff34474585485
---
# 自检报告

## 变更范围

- `packages/server/team/task-index/index-write.js`：控制面覆盖字段后重算 `row.search_text`；`pendingTasks` 分支补全 `assignee`、`executionTaskKey`、`priority`、`derivedStage`。
- `packages/server/team/task-index/query.js`：`filters.q` 查询在 `t.search_text` 基础上增加 `trellis_lower(COALESCE(t.assignee_dev_id, ''))` 与 `trellis_lower(COALESCE(t.title, ''))` 的 LIKE 兜底匹配（保留通配符转义），兼容存量滞后索引行。
- `packages/server/test/team-task-index-v10.test.js`：新增受控改派重算 `search_text`、待落地任务搜索、存量滞后索引行兜底与 LIKE 通配符转义 3 个单元测试。
- `packages/server/test/team-gitless-http.test.js`：新增 `GET /api/tasks/query` HTTP API E2E 回归测试。

## 验证结果

- `npx oxfmt --check`：4 个改动文件全部通过。
- `node --test packages/server/test/team-task-index-v10.test.js packages/server/test/team-gitless-http.test.js packages/server/test/team-task-mine-scope.test.js`：35/35 通过。
- `git ls-files --eol`：4 个改动文件均为 LF 行尾。
- Spec 更新评估：本次修复属于既有索引写入/查询一致性缺陷，不涉及跨层契约或新规范，无需更新 `.trellis/spec/`。