---
mode: inline-self-check
agent: main-session
session: 3f9c1b26-8f2d-4a71-9d1e-2b6f0c5a7d34
base: 4f2621fc5d0496d065f9fec1731c7f0463986c41
scope: .trellis/scripts/common/task_store.py,.trellis/scripts/task.py,scripts/test/task-uid.test.js,.trellis/spec/backend/task-ownership-and-conflict-idempotency.md
diff: sha256:bad0d65d07dbcb814e09201bd80dbeaab94c86947371f9a75b5abe809f3632cb
---
# 检查报告：task.py uid 与存量迁移

## 变更摘要

| 文件 | 变更 |
|---|---|
| `.trellis/scripts/common/task_store.py` | `new_task_uid()`（uuidv7）、`task_uid()` 兜底 `legacy:<id>`、`iter_task_json_files()`、`external_entries_from_witops()`；`cmd_create` 写 `uid`；新增 `cmd_migrate_uid` / `cmd_migrate_external`（`--dry-run/--all/--owner/--namespace`） |
| `.trellis/scripts/task.py` | 注册 `migrate-uid` / `migrate-external` 子命令与 usage |
| `scripts/test/task-uid.test.js` | 新增 4 项用例（临时仓库 + 真实 `python3 task.py`） |
| `.trellis/spec/backend/task-ownership-and-conflict-idempotency.md` | 新增「任务稳定身份 `task.json.uid`」场景 |
| `.trellis/tasks/*/task.json` | 本仓库 kanyifei 名下任务已补 `uid` |

## 验证

```
node --test scripts/test/task-uid.test.js
# pass 4 / fail 0

python3 .trellis/scripts/task.py migrate-uid --dry-run   # would assign=13（迁移前）
python3 .trellis/scripts/task.py migrate-uid --owner kanyifei
# assigned=0 skipped=13（已迁移 + 他人任务被 owner 过滤）

python3 .trellis/scripts/task.py migrate-external --dry-run
# would update=0 skipped=13（本仓库无 meta.witops）

python3 .trellis/scripts/task.py list   # 13 tasks 正常
npx oxfmt --check scripts/test/task-uid.test.js   # clean
```

## 过程中的修正

首次直接 `migrate-uid` 会把 yhj 名下 5 个 `11-30-*` 任务的 `task.json` 一起改写，会给他带来同步冲突；
已 `git checkout` 还原，并给命令加 `--owner` 过滤（默认仍全量，文档写明共享仓库要用 `--owner`）。

## 结论

- 新建任务即带 uuidv7；`migrate-uid` / `migrate-external` 幂等；读取兜底为 `legacy:<id>`。
- 未做：对 `mdp-backend-web` 等其它仓库的存量任务执行迁移（各仓库自行执行一次）。