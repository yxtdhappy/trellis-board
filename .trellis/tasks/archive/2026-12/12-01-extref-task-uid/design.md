# 设计：task.py uid 与存量迁移

## 身份模型

```jsonc
// task.json（新增字段）
{ "id": "12-01-external-ref-primitive", "uid": "01930c1e-7f3a-7c2b-9d41-1a2b3c4d5e6f", ... }
```

- `uid` 用 uuidv7（时间有序，便于排序与分页），由 `task.py create` 在 `task_data` 落盘前生成。
- 读取兜底：`task_uid(data)` 返回 `data["uid"]`，缺失时返回 `"legacy:<id>"`，供服务端派生层标记 `legacy`。
- `uid` 与目录名解耦：改名/归档/跨 worktree 不变。

## 命令

| 命令 | 行为 |
|---|---|
| `task.py migrate-uid [--dry-run] [--all]` | 为缺 `uid` 的任务补写；`--all` 含 `archive/`；幂等；每个任务写一条 `uid_assigned` 状态事件 |
| `task.py migrate-external [--dry-run] [--namespace witops@prod] [--all]` | 把 `meta.witops` 转写为 `meta.external[]`；按 `(namespace, ref)` 去重；不改写 `meta.witops` |

> 共享仓库注意：`--owner <developer>` 只处理指定负责人的任务，避免改写他人的 `task.json`
> 触发团队同步冲突。多人仓库里请用它（或 `TRELLIS_DEVELOPER`）而不是全量迁移。

`ref` 规则（迁移用，语义留在迁移命令内，服务端不解析）：`type==3 → story:<storyId|businessId>`，
其它 → `workitem:<businessId>`。`payload` 只带 `code`/`storyCode` 等展示字段。

## 兼容

- 老任务文件没有 `uid`：读取走 `legacy:` 前缀；`migrate-uid` 之后自动变为真 uuid。
- `meta.external` 与 `meta.witops` 双写窗口内可以并存，`migrate-external` 只追加不删除。
