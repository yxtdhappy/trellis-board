# 实施：task.py uid 与存量迁移

1. `.trellis/scripts/common/task_store.py`
   - 新增 `new_task_uid()`（uuidv7）与 `task_uid(data)`。
   - `cmd_create` 的 `task_data` 加 `uid`。
   - 新增 `cmd_migrate_uid` / `cmd_migrate_external`（含 `--dry-run`、`--all`、`--namespace`）。
2. `.trellis/scripts/task.py`：注册两个子命令、补 usage。
3. 测试：`scripts/test/task-uid.test.js`（临时仓库 + 真实 `python3 task.py`）。
4. 文档：`.trellis/spec/guides/` 或 workflow 里补 `uid` 契约（若已有任务文件格式说明则就地更新）。

## DoD

- 新建任务带 `uid`；`migrate-uid` 幂等；`migrate-external` 幂等且不改 `meta.witops`。
- `python3 .trellis/scripts/task.py validate` 对既有任务仍通过。
