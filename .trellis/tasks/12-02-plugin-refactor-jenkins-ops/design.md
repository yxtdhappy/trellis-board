# jenkins-ops 拆分设计

## 目标结构

```text
plugins/jenkins-ops/
  index.js
  server/
    config.js
    state.js
    services/jenkins/{client,jobs,builds,queue,artifacts}.js
    routes/{settings,jobs,builds,queue,artifacts}.js
  panel/
    index.html
    app.js
    app.css
    core/{store,bridge-api,dom,format}.js
    views/{connection,jobs,job,build,settings}.js
  test/（保留 fake-jenkins 与现有测试）
```

## 后端边界

- `server/config.js`：默认地址、超时、重试、认证配置，唯一来源。
- `state.js`：当前配置、缓存、in-flight。
- `services/jenkins/client.js`：HTTP、认证、超时、重试、错误映射。
- `jobs.js`/`builds.js`/`queue.js`/`artifacts.js`：领域 API 与归一化。
- routes：settings/jobs/builds/queue/artifacts，保留 19 条路由与原顺序。
- 合并 `index.js:37` 与 `jenkins-client.js:66` 附近重复配置/工具逻辑。

## 面板边界

- `store.js`：连接状态、jobs、当前 job/build、日志、队列、产物、设置。
- `bridge-api.js`：所有 bridge 调用。
- `views/*`：连接、作业列表、作业详情、构建、设置。
- `app.js`：初始化、导航、轮询、全局事件。

## 兼容性

- 默认地址 `http://ci.weintdata.cn`、`allowMissingSecrets`、账号密码/凭据解析不变。
- 19 条路由、10 个 capability 方法、错误码与响应结构不变。
- 经典脚本命名空间 `window.Jenkins`；`panelAssets` 白名单。

## 风险

- Jenkins 认证/重试/错误映射是行为关键；先补 client 测试再迁移。
- 花括号 job 名、队列/产物特殊编码必须保留。
