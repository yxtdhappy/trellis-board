# witops-core 拆分设计

## 目标结构

```text
plugins/witops-core/
  index.js
  server/
    config.js
    state.js
    routes/{items,session,projects,dispatch,agent}.js
    services/{auth,dispatch,workitems,worklogs,mapper}.js
    capabilities/index.js
  panel/
    index.html
    team.html
    app.js
    app.css
    core/{store,bridge-api,dom,format}.js
    views/{list,filters,projects,developers}.js
    dialogs/{preview,create}.js
    detail.js
    detail.css
    sanitize-html.js
    link-badge.js
    team.js
  test/（保持现有文件，必要时按 routes/services 分组）
```

## 后端边界

- `index.js`：配置、state、routes、capabilities、panelAssets 装配。
- `server/routes/items.js`：我的任务、任务列表、子项、详情、刷新、筛选、偏好。
- `server/routes/session.js`：认证、凭据、会话、登录/登出、用户/迭代。
- `server/routes/projects.js`：项目、开发者、绑定。
- `server/routes/dispatch.js`：派发预览/创建、同步、导入、执行、状态。
- `server/routes/agent.js`：Agent API 11 条路由。
- `server/services/*`：包装/迁移 `auth.js`、`dispatch.js`、`create-workitems.js`、`mapper.js`；route 不直接访问平台 HTTP。
- `server/capabilities/index.js`：4 个 capability、19 个方法不变。

## 面板边界

- `core/store.js`：任务树、筛选、项目、开发者、登录状态、缓存。
- `core/bridge-api.js`：所有 bridge 调用。
- `views/list.js`、`filters.js`、`projects.js`、`developers.js`：各自渲染与事件。
- `dialogs/preview.js`、`create.js`：派发预览/创建。
- `detail.js`、`sanitize-html.js`、`link-badge.js` 保持独立；`team.js` 仅 team 模式加载。
- `app.js`：初始化、导航、全局事件。

## 兼容性

- 42 条路由按原顺序注册；同一路径的 GET/POST/DELETE 不能换序。
- 19 个 capability 方法、access、timeout 不变。
- `panelAssets` 白名单展开后保留 `/panel/${name}` 行为。
- 经典脚本命名空间 `window.Witops`。

## 风险

- 入口巨大且已有领域模块，迁移时容易重复实现；优先“搬运 + 注入依赖”，不重写逻辑。
- team 模式与 standalone 的 store 分区、会话/凭据行为必须保持。
