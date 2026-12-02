# acp-dispatch 实施计划

1. 读 `index.js`、`panel/app.js`，标出 11 条路由、三处重复逻辑与真实 ACP 测试条件。
2. 补/确认面板资源 200 冒烟；补运行记录构造、会话复用、取消共用测试。
3. 提取 `server/config.js`、`state.js`。
4. 把 ACP 进程/连接抽到 `acp-client.js`；会话复用抽到 `sessions.js`；运行记录/事件抽到 `runs.js`。
5. 合并重复构造/取消实现，路由保留 `/panel/cancel` 与 `/cancel` 两个入口。
6. 拆 `routes/dispatch.js`、`routes/runs.js`，按原顺序注册。
7. 拆 `panel/core/*`，旧 `app.js` 通过 facade 调用；迁移 views。
8. 更新 HTML 顺序与 `panelAssets`；`app.js` ≤150 行。
9. 运行 acp 定向测试与 oxlint，手工冒烟派发/运行/日志/取消。

## 验证

```bash
yarn test --scope=plugins --file=acp-dispatch
node_modules/.bin/oxlint plugins/acp-dispatch
```

## 退出标准

- 11 条路由与 manifest 不变；重复逻辑合并；真实 ACP skip 条件不变。
- 所有面板资源 200；测试 0 fail；oxlint 0 error。
