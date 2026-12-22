# witops-workbench 重构实现报告

- `plugins/witops-workbench/index.js` 1782 → 41 行；`panel/app.js` 1537 → 17 行。
- 后端拆为 `server/config.js`、`server/helpers.js`、`server/services/workbench.js`、`server/routes/index.js`；保留 30 条路由/19 个 capability。
- 面板拆为 `panel/core/{state,helpers,events}.js`、`panel/views/{board,workspace}.js`、`panel/dialogs/test.js`。
- 新增 `test/panel-assets.test.js` 与 `test/index.test.js`；4 个测试通过，Playwright 面板冒烟通过。
- 注意：该插件目录被 `.gitignore` 的 `plugins/*` 忽略，改动保持本地私有；本任务 commit 字段仅指向父任务的工作提交。
