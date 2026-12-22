# 插件重构：acp-dispatch

## Goal

合并 `acp-dispatch` 中重复的派发、会话复用与取消路径，把 ACP 客户端、会话、运行记录与面板按标准目录落位，保持 11 条路由、真实 ACP skip 条件与派发行为不变。

## In Scope

- 后端：`server/config.js`、`server/state.js`、`server/services/{acp-client,sessions,runs}.js`、`server/routes/{dispatch,runs}.js`。
- 面板：`panel/core/{store,bridge-api,dom,format}.js`、`panel/views/{runs,detail}.js`。
- `index.js` 与 `panel/app.js` 收缩为装配层。
- `panelAssets` 登记全部新增资源。

## Out of Scope

- 不改变 11 条路由的 method/path、请求体、响应结构、错误码。
- 不改变 ACP 进程启动、会话复用、运行记录、事件发布、日志捕获行为。
- 不改变 `TRELLIS_REAL_ACP` 的真实用例 skip 条件。
- 不修改 manifest。
- 不引入 TypeScript/Vue/React/构建器/ES module 面板。

## Requirements

### R1 去重

- 合并 `plugins/acp-dispatch/index.js:408` 与 `:576` 附近重复的运行记录构造。
- 合并 `index.js:441` 与 `:605` 附近的会话复用逻辑。
- 合并 `/panel/cancel` 与 `/cancel` 的重复取消逻辑，保留两个路由但共用 service。
- 不改变错误码、事件名、payload 结构。

### R2 服务分层

- `server/services/acp-client.js`：ACP 进程/连接、消息发送、超时、取消。
- `sessions.js`：按任务/run 复用会话、生命周期、清理。
- `runs.js`：运行记录、状态、历史、事件发布。
- route 只做请求解析与响应映射。

### R3 路由分层

- `server/routes/dispatch.js`：`/dispatch`、`/runs`、`/status`、`/executions`。
- `server/routes/runs.js`：`/cancel`、`/panel/prompt`、`/panel/cancel`、`/panel/data`。
- 保留 11 条路由与原注册顺序。

### R4 面板分层

- `panel/core/store.js` 保存运行列表、执行记录、选中 run、日志、错误。
- `panel/core/bridge-api.js` 封装 bridge 调用。
- `panel/views/{runs,detail}.js` 负责运行列表、详情、日志、取消。
- `panel/app.js` 只做初始化、导航、全局事件与轮询。

### R5 测试

- 保留现有 `test/index.test.js`、`test/manifest.test.js`、`test/real.test.js`。
- 补面板资源 200 冒烟（如现有覆盖不足）。
- 补运行记录构造、会话复用、取消共用的单元测试。
- 真实 ACP 用例仍默认 skip；设置 `TRELLIS_REAL_ACP=1` 时可运行。

## Acceptance Criteria

- [ ] `index.js` ≤150 行；`panel/app.js` ≤150 行。
- [ ] 重复运行记录/会话/取消逻辑合并为单一实现。
- [ ] 11 条路由与 manifest 无变化。
- [ ] 所有面板资源 200；测试 0 fail；oxlint 0 error。
- [ ] 真实 ACP skip 条件不变。

## Verification

```bash
yarn test --scope=plugins --file=acp-dispatch
node_modules/.bin/oxlint plugins/acp-dispatch
```

手工冒烟：面板运行列表/详情/日志/取消、手动派发、executions、状态接口。

## Notes

- ACP 客户端涉及子进程与事件；先补单元测试，再迁移实现。
- 不改变 `/panel/cancel` 与 `/cancel` 两个入口的兼容性。
