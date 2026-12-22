# jenkins-ops 重构实现报告

- `plugins/jenkins-ops/index.js` 收敛为 18 行；启动编排移入 `server/services/jenkins.js`。
- Jenkins transport/client 拆为 `server/services/jenkins/{client,jobs,builds,queue,artifacts}.js`；保留 19 条路由/10 个 capability。
- 面板拆为 `panel/core/{state,polling}.js`、`panel/views/{jobs,build}.js`、`panel/dialogs/settings.js`，`panel/app.js` 40 行。
- 验证：index 18/18、accounts-integration + manifest 11/11、面板资源 200；oxlint 0 error。
