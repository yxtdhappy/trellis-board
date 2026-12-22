# jenkins-ops 实施计划

1. 读 `index.js`、`jenkins-client.js`、`panel/app.js`，列出 19 条路由、10 个 capability 方法、客户端重复配置。
2. 保留/补 `test/panel-assets.test.js` 与 client 级测试（认证失败、超时、错误映射、队列/产物解析）。
3. 提取 `server/config.js`，删除 `index.js` 与 client 中重复的默认值/工具。
4. 拆 `services/jenkins/{client,jobs,builds,queue,artifacts}.js`；保持请求路径、编码、超时、重试不变。
5. 拆 `routes/{settings,jobs,builds,queue,artifacts}.js`，按原顺序注册。
6. 拆 `panel/core/*`，旧 `app.js` 通过 facade 调用；再迁移 `views/*`。
7. 更新 HTML 脚本顺序与 `panelAssets`；`app.js` ≤150 行。
8. 运行 jenkins 定向测试与 oxlint，手工冒烟连接/作业/构建/队列/产物。

## 验证

```bash
yarn test --scope=plugins --file=jenkins-ops
node_modules/.bin/oxlint plugins/jenkins-ops
```

## 退出标准

- 19 条路由/10 个 capability 方法不变；默认地址与凭据行为不变。
- 所有面板资源 200；测试 0 fail；oxlint 0 error。
