# 设计：预占与冲突裁决

## 状态机

- `reserved --(TTL 到期 / sweep / release)--> revoked`
- `reserved --(派生确认)--> active`
- `claim` 命中他人 live 行 → 409；派生层发现两个任务声明同一 ref → 双方 `conflict`。
- `conflict --(resolve keep/repoint)--> active`，对手行转 `revoked`。

## 关键决策

1. 过期预占在 `claim` 内联回收（读时判断），同时提供 `POST /api/external-refs/sweep` 供运维批量清理。
2. 裁决不做自动抢占：必须显式 `action: keep | repoint`，避免静默改归属。
3. 裁决逻辑放 `external-refs/reservations.js`，与基础 CRUD 分离，便于单独测试。

## 测试策略

直接对 service 层做状态迁移断言，并用真实 Runtime 验证 `(namespace, ref)` 唯一索引拒绝重复插入。
