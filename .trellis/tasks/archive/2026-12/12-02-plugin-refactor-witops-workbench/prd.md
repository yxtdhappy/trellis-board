# 插件重构：witops-workbench

## Goal

先为 `witops-workbench` 建立测试基线，再把它从 1782 行入口与 1537 行面板脚本拆成 `server/` + `panel/core|views|dialogs|components`，保持关注列表、需求汇总、Trellis 任务、CI、测试/大纲/回归行为不变。

## In Scope

- 测试：`test/manifest.test.js`、`test/index.test.js`、纯函数测试、面板资源 200 冒烟。
- 后端：`server/config.js`、`server/state.js`、`server/services/{watchlist,test-targets,outline,regression,ci}.js`、`server/routes/{watch,tests,regressions,ci,settings}.js`、`server/capabilities/index.js`。
- 面板：`panel/core/{store,bridge-api,dom,format}.js`、`panel/views/{watch,mine,tasks,ci}.js`、`panel/dialogs/{test,outline,regression,settings,detail}.js`、必要的 `panel/components/`。
- `index.js` 与 `panel/app.js` 收缩为装配层。
- `panelAssets` 登记全部新增资源。

## Out of Scope

- 不改变 30 条路由的 method/path、请求体、响应结构、错误码。
- 不改变 `witops.workbench` capability 的 19 个方法、access、timeout。
- 不改变 UI 文案、布局、默认值、轮询间隔、CI 参数约定。
- 不修改 manifest 的 id/version/permissions/provides/panels。
- 不引入 TypeScript/Vue/React/构建器/ES module 面板。

## Requirements

### R1 测试先行

- 为 watchlist、summary、settings、CI、tests/outlines/regressions 关键路径补测试。
- 为 summary 合并、筛选、排序、测试目标解析等纯函数补单元测试。
- 面板资源 200 冒烟覆盖 `/panel`、`/panel/app.js`、`/panel/app.css`。
- 记录当前 30 条路由与 19 个 capability 方法作为对照。

### R2 后端分层

- `server/state.js` 管理 watchlist、settings、缓存、in-flight 任务与 dispose。
- `server/services/*` 不直接访问 `ctx.http`；通过注入的 capabilities/tasks/store/events 工作。
- `server/routes/*` 只做请求解析、校验、调用 service、响应映射。
- `server/capabilities/index.js` 注册原有 19 个方法，方法名与 access 不变。
- `index.js` 只做配置、state、routes、capabilities、panelAssets 装配。

### R3 面板分层

- `panel/core/store.js` 单一状态：watchlist、summary、settings、activeView、filters、runs、error。
- `panel/core/bridge-api.js` 统一封装所有 bridge/HTTP 调用；视图不直接调用 bridge。
- `panel/views/*` 各自负责渲染与事件，不跨视图 import。
- `panel/dialogs/*` 负责测试、大纲、回归、设置、详情弹窗。
- `panel/app.js` 只做初始化、导航、全局事件与轮询调度。

### R4 资源与兼容

- `panelAssets` 包含所有 `core/`、`views/`、`dialogs/`、`components/` 脚本与样式。
- `panel/index.html` 脚本顺序稳定；经典脚本命名空间 `window.Workbench`。
- 保留当前 `/panel` 路由与 manifest panel entry。

### R5 行为不变

- 30 条路由与 19 个 capability 方法不变。
- 关注列表增删、刷新、设置保存、需求汇总、Trellis 任务、CI 状态/触发/日志、测试与回归流程不变。
- 事件 `test.finished` 的发布行为不变。

## Acceptance Criteria

- [ ] `index.js` ≤150 行；`panel/app.js` ≤150 行。
- [ ] 后端按 `server/{config,state,routes,services,capabilities}` 落位。
- [ ] 面板按 `panel/core|views|dialogs|components` 落位。
- [ ] 30 条路由、19 个 capability 方法无变化。
- [ ] 所有面板资源 200；测试 0 fail；oxlint 0 error。
- [ ] 关键路径有 L3 测试，UI 行为不变。

## Verification

```bash
yarn test --scope=plugins --file=witops-workbench
node_modules/.bin/oxlint plugins/witops-workbench
```

手工冒烟：关注列表加载/刷新/设置保存；我的需求；Trellis 任务；CI 状态与日志；测试弹窗；大纲生成/保存；回归预检/启动；详情弹窗与轮询。

## Notes

- 该插件当前没有测试目录，必须先补测试再拆。
- 面板文件多，按 view 粒度迁移；旧 `app.js` 可作为临时 facade。
