# 插件重构：jenkins-ops

## Goal

拆分 `jenkins-ops` 的 878 行客户端与 642 行面板脚本，把 Jenkins API、路由、面板视图按标准目录落位，合并重复的配置/工具逻辑，保持构建、队列、产物与凭据行为不变。

## In Scope

- 后端：`server/services/jenkins/{client,jobs,builds,queue,artifacts}.js`、`server/routes/{settings,jobs,builds,queue}.js`、`server/config.js`、`server/state.js`。
- 面板：`panel/core/{store,bridge-api,dom,format}.js`、`panel/views/{connection,jobs,job,build,settings}.js`。
- `index.js` 与 `panel/app.js` 收缩为装配层。
- `panelAssets` 登记全部新增资源。
- 合并 `plugins/jenkins-ops/index.js:37` 与 `jenkins-client.js:66` 附近重复的配置/工具逻辑。

## Out of Scope

- 不改变 19 条路由的 method/path、请求体、响应结构、错误码。
- 不改变 `jenkins.ops` capability 的 10 个方法、access、timeout。
- 不改变默认 Jenkins 地址、账号密码存储、凭据解析、代理/重试/超时行为。
- 不修改 manifest。
- 不引入 TypeScript/Vue/React/构建器/ES module 面板。

## Requirements

### R1 客户端分层

- `server/services/jenkins/client.js`：HTTP 请求、认证、超时、重试、错误映射。
- `jobs.js`、`builds.js`、`queue.js`、`artifacts.js`：按领域封装 API 与数据归一化。
- 配置归一化只保留一份；`index.js` 与 client 不重复定义默认值/工具函数。

### R2 路由分层

- `server/routes/settings.js`：`/status`、`/credentials`、`/settings`、`/password*`。
- `server/routes/jobs.js`：`/jobs`、`/job`、`/param-values`。
- `server/routes/builds.js`：`/build`、`/log`、`/build/stop`。
- `server/routes/queue.js`：`/queue`、`/queue/cancel`。
- `server/routes/artifacts.js`：`/artifacts`、`/artifact`。
- 保留 19 条路由与原注册顺序。

### R3 面板分层

- `panel/core/store.js` 保存连接状态、jobs、当前 job/build、日志、队列、产物、设置。
- `panel/core/bridge-api.js` 封装所有 bridge 调用。
- `panel/views/{connection,jobs,job,build,settings}.js` 负责渲染与事件。
- `panel/app.js` 只做初始化、导航、全局事件与轮询。

### R4 资源与测试

- `panelAssets` 包含所有 `core/`、`views/` 脚本与样式。
- 保留 `test/fake-jenkins.js` 与现有测试；补面板资源 200 冒烟。
- 如拆分 client，补 client 级测试覆盖认证失败、超时、错误映射、队列/产物解析。

### R5 行为不变

- 19 条路由、10 个 capability 方法、默认地址、凭据/设置行为不变。
- 花括号 job 名、构建触发/停止、日志、队列、产物下载行为不变。
- 面板连接/作业/构建/设置视图与错误提示不变。

## Acceptance Criteria

- [ ] `index.js` ≤150 行；`panel/app.js` ≤150 行。
- [ ] 客户端、路由、面板按目标目录落位。
- [ ] 重复配置/工具逻辑只保留一份。
- [ ] 19 条路由与 10 个 capability 方法无变化。
- [ ] 所有面板资源 200；测试 0 fail；oxlint 0 error。

## Verification

```bash
yarn test --scope=plugins --file=jenkins-ops
node_modules/.bin/oxlint plugins/jenkins-ops
```

手工冒烟：连接设置、凭据保存、作业列表/搜索、参数、构建触发/停止、日志、队列、产物。

## Notes

- 现有 fake Jenkins fixture 是行为基线，拆分后继续复用。
- 默认 Jenkins 地址与 `allowMissingSecrets` 行为不能变。
