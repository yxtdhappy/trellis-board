# witops-workbench 拆分设计

## 目标结构

```text
plugins/witops-workbench/
  index.js
  link-parser.js
  server/
    config.js
    state.js
    routes/
      watch.js
      tests.js
      regressions.js
      ci.js
      settings.js
    services/
      watchlist.js
      test-targets.js
      outline.js
      regression.js
      ci.js
    capabilities/index.js
  panel/
    index.html
    app.js
    app.css
    core/{store,bridge-api,dom,format}.js
    views/{watch,mine,tasks,ci}.js
    dialogs/{test,outline,regression,settings,detail}.js
    components/
  test/
    manifest.test.js
    index.test.js
    services/
    panel-assets.test.js
```

## 后端边界

- `state.js`：watchlist、settings、trellisCache、outlineJobs、dispose。
- `services/watchlist.js`：加载/保存 watchlist、resolve、summary 编排。
- `services/test-targets.js`：测试目标解析、任务/需求/大纲关联。
- `services/outline.js`：大纲生成/保存/预览。
- `services/regression.js`：回归预检/启动。
- `services/ci.js`：CI 状态、任务、触发、日志。
- `routes/*`：HTTP 解析、校验、service 调用、响应映射。
- `capabilities/index.js`：19 个方法，名称/access/timeout 不变。

## 面板边界

- `store.js`：单一状态与订阅。
- `bridge-api.js`：所有 bridge 调用；view 不直接调用。
- `views/*`：渲染与事件；不跨 view import。
- `dialogs/*`：弹窗表单与校验。
- `app.js`：初始化、导航、轮询、全局事件。

## 兼容性

- 30 条路由、19 个 capability 方法、`test.finished` 事件不变。
- 经典脚本命名空间 `window.Workbench`；`panelAssets` 白名单。
- 保留现有 `/panel` 入口与 manifest。

## 风险

- 面板最大，容易出现加载顺序/状态共享错误；先补测试，再按 view 迁移。
- summary/refresh 缓存与 in-flight 去重是行为关键，service 需保留原有并发语义。
