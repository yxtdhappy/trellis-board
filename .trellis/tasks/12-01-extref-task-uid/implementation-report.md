# Implementation Report: 12-01-extref-task-uid

## Summary

给 Trellis 任务文件引入稳定身份 `uid`（uuidv7），并提供两个幂等迁移命令：
`migrate-uid` 为存量任务补写 `uid`，`migrate-external` 把旧的 `meta.witops` 转写成
provider 无关的 `meta.external=[{namespace, ref, payload}]`。身份不再依赖目录名
（`taskKey` 只保留展示用途）。

## Changed Files

- `.trellis/scripts/common/task_store.py`：`new_task_uid()`、`task_uid()`、`iter_task_json_files()`、
  `external_entries_from_witops()`、`cmd_migrate_uid`、`cmd_migrate_external`；`cmd_create` 的
  `task_data` 增加 `uid`。
- `.trellis/scripts/task.py`：两个子命令的解析与分发、usage。
- `scripts/test/task-uid.test.js`：uuidv7 形态、迁移幂等、`meta.external` 去重、`story:` 前缀四类用例。
- `.trellis/spec/backend/task-ownership-and-conflict-idempotency.md`：`uid` 契约与迁移要求。

## Verification

```
node --test scripts/test/task-uid.test.js   # 4 pass / 0 fail
python3 .trellis/scripts/task.py migrate-uid --owner kanyifei
python3 .trellis/scripts/task.py migrate-external --dry-run
python3 .trellis/scripts/task.py list
```

## Follow-ups

- 其它仓库（`mdp-backend-web`、`mdp-backend-service`）需要各自执行一次 `migrate-uid --owner <dev>`。
- 服务端派生层目前只解析 `meta.external`（子任务 `extref-server-schema` 落地），`meta.witops` 保留双写窗口。
