# witops-core 重构实现报告

- `plugins/witops-core/index.js` 1614 → 28 行；`panel/app.js` 1062 → 8 行。
- 后端拆为 `server/services/core.js`、`server/services/` 下原业务模块、`server/routes/{index,panel}.js`；保留 42 条路由与 19 个 capability。
- 面板拆为 `panel/core/`、`panel/views/`、`panel/dialogs/`，详情/团队页面移入 `panel/views/`；`panelAssets` 同步更新。
- 验证：detail-routes 7/7、index.test 通过、面板 13 个脚本加载无 JS 错误；oxlint 0 error。
