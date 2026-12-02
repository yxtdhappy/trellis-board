# acp-dispatch 拆分设计

## 目标结构

```text
plugins/acp-dispatch/
  index.js
  server/
    config.js
    state.js
    services/{acp-client,sessions,runs}.js
    routes/{dispatch,runs}.js
  panel/
    index.html
    app.js
    app.css
    core/{store,bridge-api,dom,format}.js
    views/{runs,detail}.js
  test/（保留现有 index/manifest/real）
```

## 后端边界

- `acp-client.js`：ACP 进程/连接、消息、超时、取消。
- `sessions.js`：按任务/run 复用、生命周期、清理。
- `runs.js`：运行记录构造、状态、历史、事件。
- routes：`/dispatch`、`/runs`、`/status`、`/executions`、`/cancel`、`/panel/{data,prompt,cancel}`。
- 合并 `index.js:408↔:576` 运行记录构造、`:441↔:605` 会话复用、`/panel/cancel`↔`/cancel` 取消逻辑。

## 面板边界

- `store.js`：运行列表、执行记录、选中 run、日志、错误。
- `bridge-api.js`：所有 bridge 调用。
- `views/runs.js`、`detail.js`：列表/详情/日志/取消。
- `app.js`：初始化、导航、轮询、全局事件。

## 兼容性

- 11 条路由、manifest、事件名/payload、错误码不变。
- `TRELLIS_REAL_ACP` skip 条件不变。
- 经典脚本命名空间 `window.AcpDispatch`；`panelAssets` 白名单。

## 风险

- 会话复用与取消竞态；先补单元测试覆盖重复 dispatch/cancel。
- 真实 ACP 用例默认 skip，不能因拆分改变条件。
