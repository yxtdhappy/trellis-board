# 插件重构基线：测试与指标

## Goal

在开始拆分前建立可比较的行为基线，证明后续重构没有改变插件行为，并记录重构前的复杂度指标。

## In Scope

- 运行并记录 `yarn test --scope=plugins` 结果。
- 运行并记录 `node_modules/.bin/oxlint plugins` 结果。
- 记录静态扫描的重复代码、超大文件、超大函数数量与位置。
- 记录每个插件的 HTTP 路由数量、capability 方法数量、manifest 关键字段。
- 为缺少面板资源测试的插件补 `/panel`、`app.js`、`app.css` 返回 200 的 L3 冒烟测试。
- 将基线结果写入本任务目录。

## Out of Scope

- 不拆分 `index.js` 或 `panel/app.js`。
- 不修改业务逻辑、路由、capability、事件、错误码或 manifest。
- 不引入 TypeScript、Vue/React、构建器或 ES module 面板。
- 不处理静态扫描误报规则。
- 不优化 UI、文案或默认值。

## Requirements

### R1 测试基线

所有插件测试必须跑通；`acp-dispatch` 的真实 ACP 用例允许按现有条件 skip，但必须在基线中记录。

### R2 静态指标

记录重构前的重复代码、超大文件、超大函数数量，并保留可复查的路径与行号。

### R3 契约清单

记录每个插件的路由与 capability 清单，作为拆分后的对比依据。

### R4 面板资源冒烟

至少覆盖：

- `GET /api/plugins/<id>/panel`
- `GET /api/plugins/<id>/panel/app.js`
- `GET /api/plugins/<id>/panel/app.css`（若存在）

断言状态码 200、内容非空；不新增 DOM 测试依赖。

### R5 行为不变

基线任务只增加测试与记录，不改插件运行时行为。

## Acceptance Criteria

- [ ] `yarn test --scope=plugins` 结果已记录。
- [ ] `oxlint plugins` 结果已记录。
- [ ] 静态扫描指标已记录。
- [ ] 每个插件的路由/capability/manifest 清单已记录。
- [ ] 面板资源 200 冒烟测试已补齐并通过。
- [ ] 没有业务代码或 manifest 变更。
- [ ] 基线结果可供后续 child task 对比。

## Notes

- 本任务完成后，后续插件拆分任务以本任务记录作为行为对照。
- 面板资源测试使用现有 `createHarness`，不引入 jsdom/happy-dom。
