# PRD：witops-core provider 适配与面板关联 UI

父任务：`12-01-external-ref-primitive`。范围：`plugins/witops-core/`（fullstack）。
前置：`.trellis/tasks/archive/2026-12/12-01-witops-panel-inline-detail`（面板内联详情，已完成）。

## 背景

现有绑定的唯一载体是 `task.json.meta.witops`（写 `dispatch.js:717`，读 `links.js:23`），
跨机器不可见、并发会重复导入、改名断链。平台原语就绪后，插件要成为第一个 provider。

## 范围

1. 新增 `plugins/witops-core/provider.js`：`namespaceOf(config)`、`refOf(type,id)`
   （`story:R…` / `workitem:T…`）、`payloadOf(item)`、`typeOf(ref)`、`parseRef(ref)`。
2. `links.js` 三源（`TRELLIS_WITOPS_LINKS=file|shadow|server`，默认 `shadow`），
   `shadow` 负责对账与告警，`server` 以服务端为准。
3. 导入流程改为 `find → claim(ttl) → create → updateMeta(meta.external) → confirm`；
   任一步失败释放预占；离线写 `meta.witops.pendingSync` 并由 schedule 补账。
4. `plugin.json` 增加 `externalNamespaces: ["witops@prod"]`（实例可配）。
5. 面板：状态列徽标 `已承接` / `冲突` / `待同步`；行内「解绑关联」「改指当前任务」
   二次确认后调用新增 `POST /item-detail/action`（转发 `unbind`/`repoint`）。
6. 旧 `meta.witops` 继续读写（迁移窗口），`migrate-external` 后可关。

## 验收

| # | 验收 |
|---|---|
| AC1 | 两个客户端先后导入 T173768：第二个看到「已承接」并指向已有 Trellis 任务，不新建 |
| AC2 | `TRELLIS_WITOPS_LINKS=file` 行为与当前一致（179 项插件测试全绿） |
| AC3 | `shadow` 模式下文件与服务端不一致时出现「待同步」徽标与日志 `external_ref.mismatch` |
| AC4 | 服务端不可达仍可导入，恢复后自动补 claim 且徽标消失 |
| AC5 | 「解绑关联」二次确认后状态列恢复，服务端该行 `revoked` |
| AC6 | 「改指当前任务」后原任务失去关联、当前任务获得关联，审计含前后任务 |
| AC7 | 面板不出现跳转 WitOps 的链接（沿用内联详情交互） |

## 依赖 / 不做

- 依赖 `12-01-extref-host-capability`。
- 不做双向字段同步（状态/工时回写沿用现有 `witops.dispatch` 能力）。
