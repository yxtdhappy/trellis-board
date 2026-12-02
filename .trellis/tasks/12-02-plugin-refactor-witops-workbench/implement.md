# witops-workbench 实施计划

1. 读 `index.js`、`panel/app.js`，列出 30 条路由、19 个 capability 方法、面板视图与全局状态。
2. 补 `test/manifest.test.js`、`test/panel-assets.test.js`，先让资源 200 冒烟通过。
3. 补 `test/index.test.js` 覆盖 watchlist、summary、settings、CI、tests/outlines/regressions 关键路径。
4. 提取 `server/config.js`、`server/state.js`；把纯函数（summary/筛选/解析）移到 service 并补单元测试。
5. 拆 `server/services/*` 与 `server/routes/*`，按原顺序注册；跑 workbench 测试。
6. 拆 `panel/core/*`，旧 `app.js` 通过 facade 调用新模块，保持 UI 不变。
7. 按 view 迁移 `panel/views/*` 与 `panel/dialogs/*`；更新 HTML 脚本顺序与 `panelAssets`。
8. `panel/app.js` 收缩到 ≤150 行；清理旧 facade/死代码。
9. 运行定向测试与 oxlint，手工冒烟关键路径。

## 验证

```bash
yarn test --scope=plugins --file=witops-workbench
node_modules/.bin/oxlint plugins/witops-workbench
```

手工冒烟：关注列表、设置、summary、我的需求、Trellis 任务、CI、测试/大纲/回归、详情轮询。

## 退出标准

- `index.js`/`panel/app.js` ≤150 行；30 条路由/19 个 capability 方法不变。
- 所有面板资源 200；测试 0 fail；oxlint 0 error。
