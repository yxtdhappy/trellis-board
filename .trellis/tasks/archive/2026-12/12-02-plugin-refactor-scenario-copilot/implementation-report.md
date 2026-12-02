# scenario-copilot 重构实现报告

- `plugins/scenario-copilot/index.js` 收敛为 18 行；启动编排移入 `server/services/scenario.js`，路由移入 `server/routes/index.js`。
- 面板拆为 `panel/core/state.js`、`panel/views/{tasks,runs}.js`、`panel/dialogs/outline.js`，`panel/app.js` 31 行。
- 保留原 19 条路由、16 个 capability、MOM 环境探测、artifact 路径与大纲/回归状态机。
- 验证：manifest、panel assets、outline-flow 与相关测试通过。
