# 插件重构：accounts-core 试点

## Goal

用 `accounts-core` 验证 `plugins/README.md` 的标准目录与面板拆分模式：后端拆 `server/routes` 与 `server/services`，面板拆 `panel/core` 与 `panel/views`，更新 `panelAssets`，保持账号、系统绑定、凭据解析行为不变。

## In Scope

- 后端：`server/config.js`、`server/routes/{accounts,systems,credentials}.js`、`server/services/accounts.js`。
- 面板：`panel/core/{store,bridge-api,dom,format}.js`、`panel/views/{accounts,systems}.js`、必要的 `panel/dialogs/`。
- `index.js` 与 `panel/app.js` 收缩为装配层。
- `panelAssets` 登记所有新增面板资源。
- 测试：routes/services/panel 资源冒烟；保留现有 15 条路由与 3 个 capability 方法。

## Out of Scope

- 不改变账号/系统/密码/凭据的字段、校验、错误码、事件或 UI 文案。
- 不改变 `panel/widget/credentials-widget.js` 的跨插件复用路径。
- 不引入 TypeScript、Vue/React、构建器或 ES module 面板。
- 不修改 manifest 的 id、version、permissions、provides、panels。

## Requirements

### R1 后端分层

- `server/services/accounts.js` 承载账号/系统/密码/凭据业务逻辑，不直接访问 `ctx.http`。
- `server/routes/accounts.js` 负责 `/accounts*`、`/accounts/password*`。
- `server/routes/systems.js` 负责 `/systems*`。
- `server/routes/credentials.js` 负责 `/credentials` 与 capability 解析。
- 保留 `/presets`、`/status` 路由与注册顺序。

### R2 面板分层

- `panel/core/store.js` 保存账号、系统、选中项、表单状态。
- `panel/core/bridge-api.js` 统一封装 bridge 调用。
- `panel/core/dom.js`、`panel/core/format.js` 提供无业务状态的工具。
- `panel/views/accounts.js`、`panel/views/systems.js` 负责各自视图渲染与事件。
- `panel/app.js` 只做初始化、视图切换与全局事件绑定。

### R3 资源登记

- `panelAssets` 包含 `app.js`、`app.css`、`core/*.js`、`views/*.js`、`dialogs/*.js`、`widget/credentials-widget.*`。
- `panel/index.html` 按依赖顺序加载脚本。
- 所有资源 `GET /api/plugins/accounts-core/panel/...` 返回 200 且非空。

### R4 行为不变

- 15 条路由的 method/path、请求体和响应结构不变。
- `accounts.credentials` 的 3 个方法、access、timeout 不变。
- 账号密码只写不读；系统绑定与凭据解析行为不变。
- 面板主要 Tab、弹窗、密码设置、空态与错误提示不变。

### R5 测试

- 保留现有 accounts 测试全部通过。
- 新增或补充 routes 级测试、凭据解析测试、面板资源 200 冒烟。
- 不引入 DOM 测试依赖；面板逻辑用可导出的纯函数或现有 fake DOM 方式测试。

## Acceptance Criteria

- [ ] `index.js` ≤ 150 行；`panel/app.js` ≤ 150 行。
- [ ] 后端文件按 `server/routes` / `server/services` 落位，业务逻辑不在 route 内膨胀。
- [ ] 面板按 `panel/core` / `panel/views` 落位，视图不直接调用 bridge。
- [ ] `panelAssets` 登记完整，所有资源 200。
- [ ] `yarn test --scope=plugins --file=accounts-core` 0 fail。
- [ ] `node_modules/.bin/oxlint plugins/accounts-core` 0 error。
- [ ] manifest、路由、capability、UI 行为不变。

## Verification

```bash
yarn test --scope=plugins --file=accounts-core
node_modules/.bin/oxlint plugins/accounts-core
```

手工冒烟：账号列表/新增/编辑/删除、密码设置/清除、系统列表/绑定/解绑、凭据解析。

## Notes

- 该任务是后续插件的模板；目录与测试结构以本任务落地结果为准。
- 若 `panel/widget/credentials-widget.js` 被其他插件引用，路径与全局命名必须保持兼容。
