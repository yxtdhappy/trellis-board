# 设计：服务端外部关联 API

## 分层

- `packages/server/team/external-refs/service.js`：写入与仲裁（claim/find/list/release/unbind/repoint）。
- `packages/server/team/http/routes/links.js`：HTTP 门面，只做参数解析、权限与错误映射。
- `packages/server/team/permissions.js`：复用 `authorizeProject`，读=VIEW、写=WRITE_TASK。

## 关键决策

1. 冲突判定用 DB 部分唯一索引兜底，service 先查后写，写冲突时重新读赢家并抛 409。
2. `claim` 幂等：同 `(namespace, ref)` + 同 `task_uid` 走 UPDATE，payload 与 taskKey 覆盖为最新。
3. 同一任务换 ref 时先撤旧 live 行再插入，避免撞 `(task_uid, namespace)` 唯一索引。
4. 错误码 `EXTERNAL_REF_CONFLICT` 只在 team 错误集合新增，插件侧另映射 1014。
5. 审计写 `audit_event`，`target_type='external_ref'`，detail 带 namespace/ref/taskUid。

## 测试策略

真实 Runtime + 真实路由（`createTeamRuntime`），覆盖 201/200 幂等、409 带 holder、403 只读成员、400 参数、404 未知路径。
