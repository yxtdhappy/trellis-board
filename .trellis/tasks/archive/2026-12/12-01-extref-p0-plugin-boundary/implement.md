# 实施：P0 插件边界收窄

1. `packages/server/plugins/protocol.js`：加 `STORE_QUOTA_EXCEEDED: 1011`。
2. `packages/server/plugins/store.js`：`setState` 加配额检查（字节数 + 键数），错误信息带 pluginId 与当前用量。
3. `packages/server/plugins/task-service.js`：`list` 加 `scope` 语义；`updateMeta` 加键白名单与 `external` 形状校验。
4. `packages/server/plugins/supervisor.js`：`task/list` 的 `scope:'all'` 权限门禁 + 审计。
5. 插件侧：`plugins/witops-core/links.js`、`plugins/scenario-copilot/index.js`、`plugins/witops-workbench/index.js`
   显式传参；两个跨项目插件在 `plugin.json.permissions` 加 `tasks:read:all`。
6. 测试：新增 `packages/server/test/plugin-boundary.test.js`。
7. spec：`.trellis/spec/backend/plugin-runtime.md` 能力表补 `scope` 与 `tasks:read:all`、store 配额。

## DoD

- 单测与既有套件全绿；`npx oxfmt --check` 干净；spec 更新；任务目录并入工作提交。
