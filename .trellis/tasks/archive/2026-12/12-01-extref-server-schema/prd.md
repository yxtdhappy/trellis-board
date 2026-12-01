# PRD：服务端外部引用表与派生索引（v15）

父任务：`12-01-external-ref-primitive`。范围：`packages/server/database-sql/v15.js`、
`packages/server/team/snapshot/apply.js`、`packages/server/team/task-index/materialize.js`。

## 背景

服务端已存每个 `task.json` 全文（`packages/server/database-sql/v11.js:74`），但
`team_task_index`（`packages/server/database-sql/v04.js:257`）不含 meta，无法回答
「这个 WitOps 工作项被哪些 Trellis 任务承接」。

## 范围

1. 新建 `task_external_ref` 表与四个索引（DDL 见父任务 `design.md` §3）：
   `(namespace, ref)` 与 `(task_uid, namespace)` 各自在 `reserved/active` 上唯一。
2. 派生：`sync_task_space_file` 之后解析 `task.json.meta.external[]`，按 `design.md` §5 写入；
   **文件无该字段时不动数据库**，只处理本次出现的 namespace。
3. 全量重建 job：遍历最新版本文件逐 namespace 重建，输出差异报表，支持 `--dry-run`。
4. 开关 `TRELLIS_EXTERNAL_REFS=off|on`，默认 `off`（本期只建表不启用判定）。

## 验收

| # | 验收 |
|---|---|
| AC1 | 迁移在空库与既有库上均可重复执行（`CREATE TABLE IF NOT EXISTS`） |
| AC2 | 同一文件重复上传 10 次不产生重复行（幂等） |
| AC3 | 文件里删除某条 `meta.external` 后再次上传，该行变 `revoked` |
| AC4 | 两个 `task_uid` 声明同一 `(namespace, ref)`：旧行与新行都标 `conflict`，有审计 |
| AC5 | 任务目录改名后按 `task_uid` 仍能查到关联 |
| AC6 | `--dry-run` 全量重建不写库，报表列出新增/变更/撤销条数 |
| AC7 | 服务端测试全绿（`node --test packages/server/test/*.test.js`） |

## 依赖 / 不做

- 依赖 `12-01-extref-task-uid`（需要 `task_uid`）。
- 不开放 HTTP 写接口（属 `server-api`）；不做跨 provider 合并。
