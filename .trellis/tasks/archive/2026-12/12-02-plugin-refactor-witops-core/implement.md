# witops-core 实施计划

1. 读 `index.js`、`dispatch.js`、`create-workitems.js`、`auth.js`、`mapper.js`、`panel/app.js`，列出 42 条路由与 19 个 capability 方法。
2. 记录路由注册顺序与 team 模式分支；补/确认面板资源 200 冒烟覆盖 `link-badge.js` 与 team 资源。
3. 提取 `server/config.js`、`server/state.js`；把 `index.js` 中的装配与业务逻辑分离。
4. 按 items/session/projects/dispatch/agent 拆 routes；service 通过依赖注入使用 store、capabilities、tasks、events。
5. 现有领域模块迁入 `server/services/` 或保留为 service 依赖；不重写业务逻辑。
6. 拆 `panel/core/*`，旧 `app.js` 通过 facade 调用；再按 view 迁移 `views/*` 与 `dialogs/*`。
7. 保留 `detail.js`、`sanitize-html.js`、`link-badge.js`、`team.js` 的独立加载；更新 `panelAssets` 与 HTML 顺序。
8. `index.js`/`panel/app.js` 收缩到 ≤150 行；删除旧 facade/死代码。
9. 运行 witops-core 定向测试与 oxlint，手工冒烟任务树/详情/派发/登录/Agent API。

## 验证

```bash
yarn test --scope=plugins --file=witops-core
node_modules/.bin/oxlint plugins/witops-core
```

## 退出标准

- 42 条路由顺序、19 个 capability 方法不变。
- 所有面板资源 200；现有测试全部通过；oxlint 0 error。
- `index.js`/`panel/app.js` ≤150 行。
