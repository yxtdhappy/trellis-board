# PRD：服务端外部引用 API

父任务：`12-01-external-ref-primitive`。范围：`packages/server/team/http/routes/links.js`、
权限与审计（`packages/server/team/audit.js`）。

## 背景

插件需要在不自拼 HTTP 的前提下查询与预占关联；服务端需要统一的权限、错误码与审计主体。

## 范围

1. 六个路由（路径/参数见父任务 `design.md` §6）：
   `GET /api/external-refs/find`、`GET /api/external-refs/list`、
   `POST /claim`、`POST /release`、`POST /unbind`、`POST /repoint`。
2. 权限：项目读/写；写接口校验调用 agent 的项目归属；`ownerPluginId` 由宿主注入。
3. 错误码：`EXTERNAL_REF_CONFLICT`(409，带 holder)、`EXTERNAL_NAMESPACE_FORBIDDEN`(403)、
   `EXTERNAL_REF_NOT_FOUND`(404)、`EXTERNAL_REF_INVALID`(400)。
4. 审计：`external_ref.claim/release/unbind/repoint/conflict` 五类事件。
5. `claim` 幂等：同 `task_uid` 重复 claim 同一对返回同样结果，不新增行。

## 验收

| # | 验收 |
|---|---|
| AC1 | `claim` 成功后 `find` 能查到，`state=reserved` |
| AC2 | 第二个任务 `claim` 同一对返回 409 且带 holder 的 `taskUid`/`taskKey` |
| AC3 | 同任务重复 `claim` 不产生第二行（唯一索引兜底 + 幂等返回） |
| AC4 | `unbind` 后再 `claim` 可成功；`unbind` 幂等 |
| AC5 | `repoint` 改指后旧任务查不到、新任务查得到，审计含前后值 |
| AC6 | 无项目权限的 agent 调用写接口得 403，不落库 |
| AC7 | 审计事件字段齐全（actor、projectId、namespace、ref、from/to state） |

## 依赖 / 不做

- 依赖 `12-01-extref-server-schema`。
- 不做批量导入接口、不做 SSE 推送（预占刷新由 `reservation` 子任务处理）。
