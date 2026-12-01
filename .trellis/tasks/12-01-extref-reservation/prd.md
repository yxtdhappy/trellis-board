# PRD：预占、TTL 与冲突状态机

父任务：`12-01-external-ref-primitive`。范围：服务端定时任务 + `external-refs` 状态机。

## 背景

导入不是原子操作（claim → 建任务 → 写文件 → 上传 → confirm）。中间失败会留下悬空预占；
两个人同时导入同一工作项需要确定性的仲裁结果。

## 范围

1. `claim` 支持 `ttlSeconds`（默认 300，上限 3600）；写 `reservation_id`、
   `reservation_expires_at`。
2. 定时任务（沿用现有 schedule 机制，30s 粒度）扫描过期预占 → `revoked` + 审计
   `external_ref.expire`。
3. `confirm`：派生发现同 `(namespace, ref)` 且 `task_uid` 匹配 → `reserved → active`；
   若另一 `task_uid` 已 active → 两边都 `conflict` + 告警。
4. 裁决：`POST /repoint`（保留一方 active）或管理接口标记 `revoked`；
   裁决写 `external_ref.resolve` 审计。
5. 并发保护：依赖唯一索引，捕获 `SQLITE_CONSTRAINT_UNIQUE` 转成 409，不吞掉其它错误。

## 验收

| # | 验收 |
|---|---|
| AC1 | claim 后不确认，超过 TTL 自动释放，第二个任务可 claim 成功 |
| AC2 | 同一 `(namespace, ref)` 并发 claim（两个 agentId）只有一个成功，另一个 409 |
| AC3 | confirm 后 `state=active`，`reservation_*` 清空 |
| AC4 | 第二个任务在已 active 时声明 → 两行都 `conflict`，面板可展示 |
| AC5 | `repoint` 裁决后一方 active、一方 revoked，审计含裁决者 |
| AC6 | 定时任务重复执行不重复写审计（按 reservation_id 去重） |

## 依赖 / 不做

- 依赖 `12-01-extref-server-api`。
- 不做跨 namespace 的公平队列、不做优先级抢占。
