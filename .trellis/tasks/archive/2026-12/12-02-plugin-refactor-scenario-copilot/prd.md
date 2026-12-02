# 插件重构：scenario-copilot

## Goal

拆分 `scenario-copilot` 的 1462 行入口与 444 行面板脚本，把场景进程、运行记录、大纲、回归与面板视图按标准目录落位，保持子进程、超时、取消、日志与产物路径约定不变。

## In Scope

- 后端：`server/config.js`、`server/state.js`、`server/services/scenario/{process,runs,outlines,regressions}.js`、`server/routes/{runs,outlines,regressions}.js`、`server/capabilities/index.js`。
- 面板：`panel/core/{store,bridge-api,dom,format}.js`、`panel/views/{tasks,runs,detail}.js`、`panel/dialogs/outline.js`。
- `index.js` 与 `panel/app.js` 收缩为装配层。
- `panelAssets` 登记全部新增资源。

## Out of Scope

- 不改变 19 条路由的 method/path、请求体、响应结构、错误码。
- 不改变 `scenario.copilot` capability 的 16 个方法、access、timeout。
- 不改变 `MOM_*` 环境变量、场景根目录探测、输出目录、storageState、子进程命令与日志格式。
- 不修改 manifest。
- 不引入 TypeScript/Vue/React/构建器/ES module 面板。

## Requirements

### R1 进程与运行

- `server/services/scenario/process.js`：子进程启动、环境变量、超时、取消、日志流、退出码映射。
- `runs.js`：运行记录、持久化、恢复、状态归一化、历史查询。
- `outlines.js`：大纲生成/保存/解析/关联。
- `regressions.js`：回归预检、启动、取消、结果汇总。
- route 不直接 spawn 子进程；service 不直接访问 `ctx.http`。

### R2 路由分层

- `server/routes/runs.js`：`/defaults`、`/tasks`、`/history`、`/runs*`、`/run`、`/cancel`。
- `server/routes/outlines.js`：`/outlines*`。
- `server/routes/regressions.js`：`/regressions*`。
- 保留 19 条路由与原注册顺序。

### R3 面板分层

- `panel/core/store.js` 保存任务/大纲/运行/回归/日志/选中项。
- `panel/core/bridge-api.js` 封装 bridge 调用。
- `panel/views/{tasks,runs,detail}.js` 负责渲染与事件。
- `panel/dialogs/outline.js` 负责大纲生成/保存弹窗。
- `panel/app.js` 只做初始化、导航、全局事件与轮询。

### R4 资源与测试

- `panelAssets` 包含所有 `core/`、`views/`、`dialogs/` 脚本与样式。
- 保留现有 `outline-flow` 与 manifest 测试；补运行/取消/回归 service 测试与面板资源 200 冒烟。
- 使用 fake 进程/临时目录，不依赖真实 Playwright。

### R5 行为不变

- 19 条路由、16 个 capability 方法、环境变量、产物路径、日志格式不变。
- 实例重启后 running 记录收尾为中断的行为不变。
- 面板任务、运行、详情、大纲弹窗与错误提示不变。

## Acceptance Criteria

- [ ] `index.js` ≤150 行；`panel/app.js` ≤150 行。
- [ ] 进程/运行/大纲/回归按 service 落位。
- [ ] 19 条路由与 16 个 capability 方法无变化。
- [ ] 所有面板资源 200；测试 0 fail；oxlint 0 error。
- [ ] 子进程、超时、取消、日志、产物路径行为不变。

## Verification

```bash
yarn test --scope=plugins --file=scenario-copilot
node_modules/.bin/oxlint plugins/scenario-copilot
```

手工冒烟：任务大纲生成/保存/关联、运行启动/日志/取消、历史、回归预检/启动/取消。

## Notes

- 进程管理是高风险区域；先补 fake 进程测试，再迁移实现。
- 不改变 `MOM_SCENARIO_ROOT` 等环境变量名与优先级。
