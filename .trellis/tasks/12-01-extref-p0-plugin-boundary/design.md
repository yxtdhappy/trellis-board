# 设计：P0 插件边界收窄

## 现状核查（先验证再动手）

| 项 | 结论 |
|---|---|
| 子进程环境变量 | **已是最小白名单**：`packages/server/plugins/supervisor.js:774` 用 `minimalEnvironment()`（`packages/server/team/process.js:5-20`，只放行 PATH/SystemRoot/TEMP/USERPROFILE/APPDATA 等 9 个键）再加 `state.config.env`。因此原计划里的「ctx.env 白名单」**不需要新增机制**，只需加一条回归测试锁住，防止以后改坏。 |
| `ctx.secrets` 的 env 回退 | `packages/server/plugins/sdk.js:229-238` 的 Proxy 回退到子进程 `process.env`，而子进程 env 已是白名单，泄漏面等于「manifest 自己声明的 config.env」，不构成越权。 |
| `ctx.tasks.list` | `packages/server/plugins/task-service.js:394-395`：不传 `repositoryId` 就遍历全部白名单仓库，无权限门禁、无审计。 |
| `ctx.tasks.updateMeta` | `packages/server/plugins/task-service.js:250-254`：`witops` 之外的键**静默写入** `meta`，任意插件可写任意键。 |
| `ctx.store` | `packages/server/plugins/store.js:36-47` 无配额、无大小限制。 |

三处既有 `tasks.list` 无 `repositoryId` 调用点：`plugins/witops-core/links.js:23`、`plugins/scenario-copilot/index.js:1372`、`plugins/witops-workbench/index.js:786`。

## 改动

1. `task-service.list`：新增 `scope`。未传 `repositoryId` 且 `scope !== 'all'` → 抛参数错误；
   `scope: 'all'` 才遍历全部仓库，并把 `scope` 透传给调用方审计。
2. `supervisor`：`task/list` 分支判断 `params.scope === 'all'` 时要求 manifest 含 `tasks:read:all`，
   否则 `PERMISSION_DENIED`；通过时写 `audit(state, 'task_list_all', { repositories })`。
3. `task-service.updateMeta`：`ALLOWED_META_KEYS = ['witops','external','agent']`，其它键抛
   `TASK_REJECTED`；`external` 必须是 `{namespace, ref}` 数组（为后续外部引用原语预留）。
4. `store.setState`：单插件配额 5MB / 1000 键（可注入覆盖），超限抛
   `PLUGIN_STORE_QUOTA`（新增 `ERROR_CODES.STORE_QUOTA_EXCEEDED = 1011`）。
5. 三处调用点显式传参：`links.js` 传自身 `repositoryId`；`scenario-copilot`/`witops-workbench`
   保持跨项目语义 → 显式 `scope: 'all'`，并在各自 `plugin.json.permissions` 增 `tasks:read:all`。

## 验证

- 新增 `packages/server/test/plugin-boundary.test.js`：env 白名单、scope 缺省报错、
  `scope:'all'` 无权限 403、有权限放行且审计、`updateMeta` 未知键拒绝、store 超配额拒绝。
- 既有：`node --test packages/server/test/*.test.js`、`node scripts/test.mjs --scope=plugins`。
