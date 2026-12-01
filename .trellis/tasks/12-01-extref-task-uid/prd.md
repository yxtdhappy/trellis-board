# PRD：task.py uid 与存量迁移

父任务：`12-01-external-ref-primitive`。范围：Trellis CLI（`.trellis/scripts/`）。

## 背景

关联的身份必须稳定。当前任务唯一键是 `projectId::相对目录`（`packages/server/plugins/task-service.js:110`），
目录改名、归档、跨机器都会断链。

## 范围

1. `task.json` 新增 `uid`（uuidv7），`task.py create` 写入；落点
   `.trellis/scripts/common/task_store.py` 的 `task_data` 字典（约 `:579`）与写盘路径。
2. 新增 `task.py migrate-uid [--dry-run] [--all]`：为缺 `uid` 的任务补写，幂等，
   事件写 `.trellis/.state-events.jsonl`。
3. 读取兜底：无 `uid` 时返回 `f"{project}:{slug}"`，并标记 `legacy`（供派生层区分）。
4. `meta.witops` → `meta.external[]` 回填命令（`task.py migrate-external --namespace witops@prod`），
   把 `{businessType, businessId}` 转成 `{namespace, ref, payload}`；不改写 `meta.witops` 本身。
5. 文档：`.trellis/workflow.md` 或 `.trellis/spec/` 记录 `uid` 契约。

## 验收

| # | 验收 |
|---|---|
| AC1 | 新建任务 `task.json` 含 `uid`，格式为 uuidv7（时间前缀单调） |
| AC2 | `migrate-uid --dry-run` 不写盘，输出待补任务清单 |
| AC3 | 连续跑两次 `migrate-uid` 第二次 0 改动（幂等） |
| AC4 | 无 `uid` 的老任务读取走 `project:slug` 兜底且标 `legacy` |
| AC5 | `migrate-external` 对 `11-28-r35872-*` 这类真实任务生成正确 `meta.external`，重复执行不重复追加 |
| AC6 | 迁移后 `task.py validate` / `task.py show` 正常，既有任务测试不受影响 |

## 依赖 / 不做

- 无前置依赖。
- 不改任务目录结构、不改 `.state-events.jsonl` 既有事件格式。
