# 插件重构：witops-core

## Goal

拆分 `witops-core` 的 1614 行入口与 1062 行面板脚本，把路由、服务、capability 与面板视图按标准目录落位，保留现有领域模块、42 条路由注册顺序与全部行为。

## In Scope

- 后端：`server/config.js`、`server/state.js`、`server/routes/{items,session,projects,dispatch,agent}.js`、`server/services/`（迁移或包装 `auth.js`、`dispatch.js`、`create-workitems.js`、`mapper.js` 等领域模块）、`server/capabilities/index.js`。
- 面板：`panel/core/{store,bridge-api,dom,format}.js`、`panel/views/{list,filters,projects,developers}.js`、`panel/dialogs/{preview,create}.js`。
- 保留 `panel/detail.js`、`sanitize-html.js`、`link-badge.js` 的独立职责。
- `index.js` 与 `panel/app.js` 收缩为装配层。
- `panelAssets` 登记全部新增资源。

## Out of Scope

- 不改变 42 条路由的 method/path、顺序、请求体、响应结构、错误码。
- 不改变 `witops.workitems`、`witops.worklogs`、`witops.actions`、`witops.dispatch` 的 19 个方法、access、timeout。
- 不改变登录、项目、开发者、任务树、详情、派发、Agent API 的行为。
- 不修改 manifest 的 id/version/permissions/provides/panels。
- 不引入 TypeScript/Vue/React/构建器/ES module 面板。

## Requirements

### R1 后端分层

- `server/routes/items.js`：`/mine`、`/tasks`、`/children`、`/item-detail`、`/refresh`、`/filters`、`/prefs`。
- `server/routes/session.js`：`/auth`、`/credentials`、`/session*`、`/login`、`/logout`、`/users`、`/iterations`。
- `server/routes/projects.js`：`/projects`、`/developers`、`/developer-bindings`。
- `server/routes/dispatch.js`：`/dispatch*`、`/sync`、`/imported`、`/executions`、`/status`。
- `server/routes/agent.js`：`/agent/*`。
- 现有领域模块迁入 `server/services/` 或保留为 service 依赖；route 不直接调用平台 HTTP。
- `server/capabilities/index.js` 注册原有 4 个 capability、19 个方法。

### R2 面板分层

- `panel/core/store.js` 保存任务树、筛选、项目、开发者、登录状态、缓存。
- `panel/core/bridge-api.js` 统一封装 bridge 调用。
- `panel/views/list.js`、`filters.js`、`projects.js`、`developers.js` 负责各自视图。
- `panel/dialogs/preview.js`、`create.js` 负责派发预览与创建。
- `panel/app.js` 只做初始化、导航、全局事件。
- `detail.js`、`sanitize-html.js`、`link-badge.js` 保持独立文件与职责。

### R3 资源与兼容

- `panelAssets` 包含所有 `core/`、`views/`、`dialogs/`、`detail.js`、`detail.css`、`sanitize-html.js`、`link-badge.js`；team 模式保留 `team.js`。
- `panel/index.html` 与 `team.html` 加载顺序稳定；经典脚本命名空间 `window.Witops`。
- 保留 `/panel` 与 `/panel/${name}` 的资源白名单行为。

### R4 行为不变

- 42 条路由、19 个 capability 方法、事件、错误码、登录/派发/Agent API 行为不变。
- 任务树、详情、筛选、项目/开发者绑定、工时汇总、派发预览/创建、同步/导入行为不变。
- 面板主要视图、弹窗、空态、错误提示不变。

## Acceptance Criteria

- [ ] `index.js` ≤150 行；`panel/app.js` ≤150 行。
- [ ] 后端按 `server/routes` / `server/services` / `server/capabilities` 落位。
- [ ] 面板按 `panel/core|views|dialogs` 落位；detail 相关文件保留。
- [ ] 42 条路由与 19 个 capability 方法无变化，注册顺序不变。
- [ ] 所有面板资源 200；测试 0 fail；oxlint 0 error。
- [ ] `witops-core` 现有测试全部保留并通过。

## Verification

```bash
yarn test --scope=plugins --file=witops-core
node_modules/.bin/oxlint plugins/witops-core
```

手工冒烟：任务树/筛选、项目切换、开发者绑定、任务详情、派发预览/创建、登录/登出、Agent API。

## Notes

- `witops-core` 已有较多领域测试，拆分时优先保持测试文件与断言不变。
- 路由注册顺序影响同路径匹配；迁移时按原顺序注册。
