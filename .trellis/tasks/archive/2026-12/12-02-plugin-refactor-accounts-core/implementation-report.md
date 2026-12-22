# accounts-core 重构实现报告

- 入口 `plugins/accounts-core/index.js` 收敛为 43 行；路由、服务、配置分别落到 `server/routes/`、`server/services/accounts.js`、`server/config.js`。
- 面板拆为 `panel/core/`、`panel/views/`、`panel/dialogs/`，`panel/app.js` 61 行；`panelAssets` 同步登记 8 个新脚本。
- 保留 15 条路由、3 个 capability、原错误码与事件 `accounts-core/changed`。
- 验证：accounts 测试 8/8、manifest 3/3、面板资源 200；oxlint 0 error。
