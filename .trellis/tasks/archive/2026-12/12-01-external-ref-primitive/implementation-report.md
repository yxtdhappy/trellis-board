# Implementation Report: 12-01-external-ref-primitive

父任务本身不含代码，交付由 8 个子任务落地，全部已归档到
`.trellis/tasks/archive/2026-12/`：

| 子任务 | 提交 | 交付 |
| --- | --- | --- |
| `12-01-extref-p0-plugin-boundary` | `f20df255` | store 配额、`tasks.list` 显式 scope + `tasks:read:all` 审计、`meta` 白名单 |
| `12-01-extref-task-uid` | `df5b1963` | `task.json.uid`（uuidv7）、`migrate-uid`、`migrate-external` |
| `12-01-extref-server-schema` | `89c047fc` | SQLite v21 `task_external_ref` + 派生层 |
| `12-01-extref-server-api` | `c3603c61` | `/api/external-refs` 认领/查询/解绑/改指/释放 |
| `12-01-extref-reservation` | `b85517cd` | TTL 预占回收、conflict 裁决、sweep |
| `12-01-extref-host-capability` | `7e0cd1b1` | `ctx.external.*`、`externalNamespaces` 白名单、1012/1013/1014 |
| `12-01-extref-witops-provider` | `b6a0e7ff` | WitOps provider、links 三源、面板冲突/待同步徽标 |
| `12-01-extref-rollout` | `235c3842` | 端到端并发裁决、`extref-reconcile` 对账、spec 收口 |

## 关键设计

- 平台零感知 provider 语义：只存不透明 `(namespace, ref)`，唯一性/归属/状态机/审计在服务端。
- 真源仍是 `task.json.meta.external`；服务端派生，插件通过 `ctx.external` 读时降级不阻断。
- 环境维度折进 namespace（`witops@prod`），归属由 manifest `externalNamespaces` 强制。

## 未覆盖

- 真实 4402 Team 服务器与两端客户端联调：以真实 Runtime + 真实路由的进程内 E2E 替代。
- 生产灰度（`linksSource: file → shadow → server`）未执行，属运维动作。
