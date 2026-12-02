# scenario-copilot 实施计划

1. 读 `index.js`、`panel/app.js`，列出 19 条路由、16 个 capability 方法、进程/输出/环境变量约定。
2. 补 `test/panel-assets.test.js`（已有）与 service 测试：运行记录恢复、取消、回归预检、大纲关联。
3. 提取 `server/config.js`、`state.js`；把 spawn/超时/取消/log 移入 `process.js`。
4. 拆 `runs.js`、`outlines.js`、`regressions.js`；route 只做 HTTP 映射。
5. 拆 `routes/{runs,outlines,regressions}.js`，按原顺序注册；跑 scenario 测试。
6. 拆 `panel/core/*`，旧 `app.js` 通过 facade 调用；再迁移 views/dialogs。
7. 更新 HTML 脚本顺序与 `panelAssets`；`app.js` ≤150 行。
8. 运行定向测试与 oxlint，手工冒烟大纲/运行/日志/取消/回归。

## 验证

```bash
yarn test --scope=plugins --file=scenario-copilot
node_modules/.bin/oxlint plugins/scenario-copilot
```

## 退出标准

- 19 条路由/16 个 capability 方法不变；环境变量与产物路径不变。
- 所有面板资源 200；测试 0 fail；oxlint 0 error。
