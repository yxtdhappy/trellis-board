# 插件目录架构重构规划

## Goal

在 `plugins/README.md` 已定义的标准目录基础上，制定现有插件的分阶段重构方案：把后端 `onStart` 拆到 `server/`，把面板 `app.js` 拆到 `panel/core|views|dialogs|components`，补齐测试与面板资源登记，并在不改变对外行为的前提下降低重复代码和单文件复杂度。

本任务只产出规划与评审材料，不执行代码重构。

## Background

对 `plugins/` 做静态扫描得到 103 findings / 101 candidates：

- 64 条重复代码，38 条在生产代码，24 条跨插件。
- 33 条文件/函数过大。
- 6 条 `internal-info`，其中 1 条真实设计文档引用，5 条为 HTML `<section>` 与测试夹具误报。

当前最突出的结构问题：

- `plugins/witops-workbench/index.js:235` `onStart` 1547 行，30 条路由，面板 `app.js` 1537 行，0 测试。
- `plugins/witops-core/index.js:106` `onStart` 1508 行，42 条路由。
- `plugins/scenario-copilot/index.js:253` `onStart` 1210 行。
- `plugins/acp-dispatch/index.js:166` `onStart` 705 行，且存在两条高度重复的派发路径。
- `plugins/jenkins-ops/jenkins-client.js:312` `createJenkinsClient` 567 行，面板 `app.js` 642 行。

已有约束：

- 插件入口固定为 `index.js`，面板资源通过 `panelAssets` 白名单提供。
- 面板运行在 sandbox iframe，当前使用经典脚本，不走 ES module 构建。
- 桌面端直接把 `plugins/<id>/` 嵌入 EXE。
- 插件测试使用 `createHarness` 启动真实子进程，命令为 `yarn test --scope=plugins`。

## In Scope

- 按 `plugins/README.md` 标准目录，为每个插件定义目标目录映射。
- 设计 `index.js`、`server/config|state|routes|services|capabilities` 的职责边界。
- 设计 `panel/app.js`、`panel/core|views|dialogs|components` 的职责边界与状态流。
- 设计测试目录、跨插件测试脚手架、面板资源冒烟测试。
- 定义分阶段迁移顺序、依赖、验证命令与回滚策略。
- 定义每个阶段的完成标准和后续 child task 拆分方式。

## Out of Scope

- 不在本任务中修改任何插件代码。
- 不改变插件 manifest、HTTP 路由、capability、事件、错误码或 UI 行为。
- 不引入 TypeScript 编译、Vue/React 运行时或打包步骤。
- 不引入 ES module 面板资源；继续使用经典脚本。
- 不修改宿主 SDK 行为；如果后续发现必须改 SDK，另开任务。
- 不处理扫描契约、CI 或依赖治理；这些是独立任务。
- 不顺手改文案、样式、默认值或业务规则。

## Requirements

### R1 标准目录

每个中大型插件按 `plugins/README.md` 的标准目录组织；小插件允许保持扁平，只在超过阈值时升级。

### R2 入口收缩

- `index.js` 只做配置、依赖创建、路由/能力注册和清理，目标 ≤ 150 行。
- `panel/app.js` 只做 bootstrap，目标 ≤ 150 行。
- 路由、业务、视图、弹窗分别落到 `server/routes`、`server/services`、`panel/views`、`panel/dialogs`。

### R3 边界清晰

- `server/routes` 只解析请求、调用 service、返回响应，不写业务规则。
- `server/services` 不依赖 `ctx.http`，可独立测试。
- `server/state` 持有进程内状态并提供清理入口。
- `panel/core/store.js` 是面板唯一共享状态源。
- `panel/core/bridge-api.js` 集中封装所有 `bridge.get/post`。
- `panel/views` 之间不互相 import。

### R4 面板资源

- 新增面板文件必须登记到 `panelAssets`。
- HTML 脚本顺序必须显式、稳定。
- 面板资源必须有至少一个 L3 冒烟测试，证明 `/panel`、`app.js`、`app.css` 返回 200 且内容非空。

### R5 测试先行

- 没有测试的插件（尤其 `witops-workbench`）必须先补测试，再拆分。
- 测试镜像 `server/` 结构；跨插件 harness 继续放 `packages/test-support/`。
- 拆分后的行为必须由现有测试或新增测试覆盖，不能只靠手工冒烟。

### R6 行为不变

- 不改变现有 HTTP 路径、请求/响应结构、capability 方法名、事件名和错误码。
- 不改变 manifest 的 `id`、`version`、`permissions`、`provides`、`requires`、`panels`。
- 拆分只移动代码和调整模块边界，不做功能增强。

### R7 降低重复

- 优先删除死代码和重复实现，再抽公共层。
- 跨插件测试样板抽到 `packages/test-support/`。
- 面板公共工具放各插件 `panel/core/`；跨插件小组件才放 `panel/widget/`。
- 不建立跨插件的直接 import。

### R8 增量与回滚

- 每个插件独立迁移，可独立回滚。
- 每个阶段都必须有明确的验证命令和回滚点。
- 大插件拆分为多个 child task，不一次性提交。

### R9 文档边界

- `plugins/README.md` 只记录目录架构标准，不记录任务顺序或迁移优先级。
- 迁移顺序、优先级、阶段验收写在任务的 `design.md` 与 `implement.md` 中。

## Acceptance Criteria

- [ ] `design.md` 给出每个插件的目标目录映射与边界契约。
- [ ] `implement.md` 给出分阶段顺序、依赖、验证命令和回滚策略。
- [ ] 明确 `witops-workbench` 先补测试再拆分。
- [ ] 明确 `panelAssets` 与 HTML 脚本顺序的迁移规则。
- [ ] 明确 `a2a-intake` 暂不拆分的条件。
- [ ] 明确不做 TypeScript/Vue/React/构建链改造。
- [ ] 明确每个阶段完成后运行 `yarn test --scope=plugins` 与 `oxlint plugins`。
- [ ] 本任务不产生代码改动。
- [ ] 用户评审通过后再创建实施 child task 并进入 Phase 2。

## Open Questions

1. `witops-workbench` 的面板测试是否只做纯函数 + 资源 200 冒烟，还是引入 jsdom/happy-dom 做 DOM 测试？
2. 跨插件测试清单样板抽到 `packages/test-support/` 还是保留在各插件 `test/` 内？
3. `witops-core` 现有 `dispatch.js`、`create-workitems.js` 是否直接迁入 `server/services/`，还是保留原文件名只调整入口？
4. `internal-info` 的 5 条误报是否在本任务内修扫描规则，还是另开任务？
5. 是否需要在 CI 中增加插件目录/行数守卫，还是只靠评审？
