# acp-dispatch 重构实现报告

- `plugins/acp-dispatch/index.js` 收敛为 20 行；启动编排移入 `server/services/dispatch.js`，路由移入 `server/routes/index.js`。
- ACP client 移入 `server/services/acp-client.js`；合并重复 run 记录、session pool 与 cancel 逻辑。
- 面板拆为 `panel/core/state.js`、`panel/views/{list,detail}.js`、`panel/app.js` 55 行；保留 11 条路由。
- 验证：index 22/22、manifest 2/2、真实 ACP 1 skip；`/panel/cancel` 与 `/cancel` 共用取消实现。
