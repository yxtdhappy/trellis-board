# accounts-core 实施计划

## 步骤

1. 读现有 `plugins/accounts-core/index.js`、`panel/app.js`、`test/index.test.js`，列出 15 条路由与 3 个 capability 方法。
2. 先补 `test/panel-assets.test.js`，确认现有资源全 200。
3. 创建 `server/config.js`、`server/services/accounts.js`，把纯业务逻辑从 `onStart` 移出；`index.js` 只保留装配。
4. 创建 `server/routes/{accounts,systems,credentials}.js`，按原 method/path/顺序注册；跑 accounts 测试。
5. 创建 `panel/core/{store,bridge-api,dom,format}.js`，先让旧 `panel/app.js` 通过 facade 调用新模块，保持 UI 不变。
6. 创建 `panel/views/{accounts,systems}.js` 与 `panel/dialogs/*`，迁移渲染与事件；`panel/app.js` 收缩到 ≤150 行。
7. 更新 `panel/index.html` 脚本顺序与 `panelAssets` 白名单。
8. 迁移 manifest 测试到共享 helper；补 routes/services 测试。
9. 运行 accounts 定向测试与 oxlint，记录结果。

## 验证

```bash
yarn test --scope=plugins --file=accounts-core
node_modules/.bin/oxlint plugins/accounts-core
```

手工冒烟：

- 账号新增/编辑/删除、密码设置/清除；
- 系统新增/编辑/删除、绑定/解绑账号；
- 凭据解析成功/失败；
- 面板 Tab 切换、空态、错误提示。

## 退出标准

- 目标目录落位；`index.js` 与 `panel/app.js` ≤150 行。
- 15 条路由与 3 个 capability 方法不变。
- 所有 panel 资源 200；测试 0 fail；oxlint 0 error。
