# 插件目录架构重构实施计划

> 本文是后续执行计划。当前任务只做规划与评审，未执行任何代码修改。用户确认 PRD/design/implement 后再创建 child task 并进入 Phase 2。

## 0. 总原则

- 行为不变：不改变路由、capability、事件、错误码、manifest、UI 文案与默认值。
- 先测试后拆分：没有测试的插件先补测试基线。
- 一个插件一个 child task，一个可独立回滚的提交范围。
- 每个阶段结束都运行 `yarn test --scope=plugins` 与 `node_modules/.bin/oxlint plugins`。
- 面板新增文件必须登记 `panelAssets`，并补资源 200 冒烟。
- 不引入 TypeScript、Vue/React、构建器或 ES module 面板。

## 1. 基线冻结

目标：在改代码前记录可比较的行为与指标。

### 步骤

- [ ] 运行并保存 `yarn test --scope=plugins` 输出。
- [ ] 运行并保存 `node_modules/.bin/oxlint plugins` 输出。
- [ ] 记录静态扫描结果：重复代码、超大文件、超大函数的数量与位置。
- [ ] 记录每个插件的路由数量、capability 数量、manifest 关键字段。
- [ ] 记录每个面板的入口文件、资源列表、主要视图。
- [ ] 为每个插件补一个“面板资源 200”冒烟测试（若已有则跳过）。

### 验证

```bash
yarn test --scope=plugins
node_modules/.bin/oxlint plugins
```

### 退出标准

- 基线测试全绿（允许 `acp-dispatch` 真实 ACP 用例默认 skip）。
- 基线指标写入任务 research 或 child task 文档。

## 2. Phase 1：共享测试脚手架 + 试点 `accounts-core`

目标：用最小插件验证标准目录、面板资源登记和测试结构。

### 2.1 共享 manifest helper

- [ ] 在 `packages/test-support/` 增加 `plugin-manifest.js`。
- [ ] 提供向后兼容的 `assertPluginManifest({ id, pluginDir, expected })`。
- [ ] 先迁移 `accounts-core/test/manifest.test.js`，确认行为不变。
- [ ] 再迁移其他插件，保留各自差异化断言。

### 2.2 `accounts-core` 试点

- [ ] 后端拆 `server/routes/{accounts,systems,credentials}.js` 与 `server/services/accounts.js`。
- [ ] 面板拆 `panel/core/` 与 `panel/views/{accounts,systems}.js`。
- [ ] `index.js` 与 `panel/app.js` 收缩为装配层。
- [ ] 更新 `panelAssets` 与 HTML 脚本顺序。
- [ ] 保留 `panel/widget/credentials-widget.js` 的跨插件复用路径。

### 验证

```bash
yarn test --scope=plugins --file=accounts-core
yarn test --scope=plugins
node_modules/.bin/oxlint plugins
```

### 回滚

- `accounts-core` 独立提交；可整体 revert。
- 共享 helper 先加新 API，不删除旧断言逻辑。

### 退出标准

- 试点目录与 `plugins/README.md` 一致。
- 面板主要 Tab、账号/系统弹窗、密码设置行为不变。
- 共享 helper 在其他插件迁移前不破坏现有测试。

## 3. Phase 2：`witops-workbench`

目标：先建立测试基线，再拆最大单体。

### 3.1 测试基线

- [ ] `test/manifest.test.js`。
- [ ] `test/index.test.js`：watchlist、summary、settings、CI、tests/outlines/regressions 关键路径。
- [ ] 纯函数测试：summary/筛选/格式化/测试目标解析。
- [ ] 面板资源 200 冒烟：`/panel`、`app.js`、`app.css`。
- [ ] 记录当前路由列表与 capability 列表。

### 3.2 后端拆分

- [ ] `server/config.js`、`server/state.js`。
- [ ] `server/services/{watchlist,test-targets,outline,regression,ci}.js`。
- [ ] `server/routes/{watch,tests,regressions,ci,settings}.js`。
- [ ] `server/capabilities/index.js`。
- [ ] `index.js` 收缩到装配层。

### 3.3 面板拆分

- [ ] `panel/core/{store,bridge-api,dom,format}.js`。
- [ ] `panel/views/{watch,mine,tasks,ci}.js`。
- [ ] `panel/dialogs/{test,outline,regression,settings,detail}.js`。
- [ ] `panel/app.js` 只保留 bootstrap。
- [ ] 更新 `panelAssets` 与 HTML 脚本顺序。

### 验证

```bash
yarn test --scope=plugins --file=witops-workbench
yarn test --scope=plugins
node_modules/.bin/oxlint plugins
```

手工冒烟：

- 关注列表加载、刷新、设置保存；
- 我的需求、Trellis 任务视图；
- CI 状态与日志；
- 测试弹窗、大纲生成/保存、回归预检/启动；
- 详情弹窗与轮询。

### 回滚

- 后端与面板分开提交；面板按 view 粒度提交。
- 保留旧 `app.js` 作为临时 facade 直到所有 view 迁移完成。

### 退出标准

- `index.js`/`app.js` ≤ 150 行。
- 所有新面板资源已登记且返回 200。
- 关键路径有 L3 测试。
- 行为不变，无 manifest/路由/capability 变化。

## 4. Phase 3：`witops-core`

目标：保留已有领域模块，拆入口和面板。

- [ ] `server/routes/{items,session,projects,dispatch,agent}.js`。
- [ ] 现有 `auth.js`、`dispatch.js`、`create-workitems.js`、`mapper.js` 等迁入或保留在 `server/services/`。
- [ ] `server/capabilities/index.js`。
- [ ] `panel/core/` + `views/{list,filters,projects,developers}.js` + `dialogs/{preview,create}.js`。
- [ ] 保留 `panel/detail.js`、`sanitize-html.js`、`link-badge.js` 的独立职责。
- [ ] 42 条路由按组迁移，保持注册顺序。

验证：

```bash
yarn test --scope=plugins --file=witops-core
yarn test --scope=plugins
node_modules/.bin/oxlint plugins
```

## 5. Phase 4：`jenkins-ops`

目标：拆客户端与面板。

- [ ] `server/services/jenkins/{client,jobs,builds,queue,artifacts}.js`。
- [ ] `server/routes/{settings,jobs,builds,queue}.js`。
- [ ] `panel/core/` + `views/{connection,jobs,job,build,settings}.js`。
- [ ] 合并 `index.js:37` 与 `jenkins-client.js:66` 附近重复的配置/工具逻辑。
- [ ] 保留现有 fake Jenkins fixture。

验证：

```bash
yarn test --scope=plugins --file=jenkins-ops
yarn test --scope=plugins
node_modules/.bin/oxlint plugins
```

## 6. Phase 5：`scenario-copilot`

目标：拆分进程管理、运行记录、大纲与回归。

- [ ] `server/services/scenario/{process,runs,outlines,regressions}.js`。
- [ ] `server/routes/{runs,outlines,regressions}.js`。
- [ ] `panel/core/` + `views/{tasks,runs,detail}.js` + `dialogs/outline.js`。
- [ ] 保持子进程、超时、取消、日志、持久化行为不变。
- [ ] 不改 `MOM_*` 环境变量与产物路径约定。

验证：

```bash
yarn test --scope=plugins --file=scenario-copilot
yarn test --scope=plugins
node_modules/.bin/oxlint plugins
```

## 7. Phase 6：`acp-dispatch`

目标：合并重复派发路径，拆后端与面板。

- [ ] 合并 `index.js:408` 与 `:576` 的重复运行记录构造。
- [ ] 合并 `index.js:441` 与 `:605` 的会话复用逻辑。
- [ ] 合并 `/panel/cancel` 与 `/cancel` 的重复取消逻辑，保留两个路由但共用 service。
- [ ] `server/services/{acp-client,sessions,runs}.js`。
- [ ] `server/routes/{dispatch,runs}.js`。
- [ ] `panel/core/` + `views/{runs,detail}.js`。
- [ ] 保持真实 ACP 测试默认 skip 的条件不变。

验证：

```bash
yarn test --scope=plugins --file=acp-dispatch
yarn test --scope=plugins
node_modules/.bin/oxlint plugins
```

## 8. Phase 7：收尾

- [ ] 清理 `witops-core`、`witops-workbench` 跨文件重复。
- [ ] 清理未使用变量、重复对象键、控制字符正则告警。
- [ ] 移除不再使用的旧文件与死代码。
- [ ] 更新 `plugins/README.md` 仅当目录规则需要修正时。
- [ ] 复核静态扫描指标：重复、超大文件、超大函数下降。
- [ ] 记录最终验证结果与回滚点。

验证：

```bash
yarn test --scope=plugins
node_modules/.bin/oxlint plugins
```

## 9. Child task 拆分建议

| Child task | 范围 | 依赖 |
| --- | --- | --- |
| `plugin-refactor-baseline` | 基线测试、指标、资源冒烟 | 无 |
| `plugin-refactor-shared-test-support` | `plugin-manifest.js` 与样板迁移 | baseline |
| `plugin-refactor-accounts-core` | 试点插件 | shared-test-support |
| `plugin-refactor-witops-workbench` | 测试基线 + 后端/面板拆分 | accounts-core 试点 |
| `plugin-refactor-witops-core` | 后端路由 + 面板拆分 | baseline |
| `plugin-refactor-jenkins-ops` | 客户端 + 面板拆分 | baseline |
| `plugin-refactor-scenario-copilot` | 进程/运行拆分 | baseline |
| `plugin-refactor-acp-dispatch` | 去重 + 拆分 | baseline |
| `plugin-refactor-closeout` | 清理、指标复核、文档 | 上述全部 |

`a2a-intake` 不创建 child task；保持扁平，超过阈值再单独评估。

## 10. 依赖与并行

- 可并行：`witops-core`、`jenkins-ops`、`scenario-copilot`、`acp-dispatch` 互不依赖。
- 必须串行：baseline → shared-test-support → accounts-core 试点 → `witops-workbench`。
- `witops-workbench` 不与其他大插件并行，避免面板公共层/测试脚手架未稳定时重复返工。

## 11. API E2E 说明

本重构不改变插件 HTTP 路由、请求/响应结构、capability 方法与 manifest，因此不新增插件 API 契约变更，`trellis-api-e2e` 轮次记为 **not applicable**。若某个 child task 意外引入接口变化，必须在该 child task 内补 `api-e2e-report.md` 并重新评审。

## 12. 完成标准

- 所有目标插件按标准目录组织。
- `index.js`/`panel/app.js` 不再承载业务与视图细节。
- 新增面板资源全部登记并有 200 冒烟。
- `yarn test --scope=plugins` 全绿（允许真实 ACP skip）。
- `oxlint plugins` 无 error；warning 数量下降。
- 静态扫描的重复与超大文件指标明显下降。
- 没有功能、路由、capability、manifest 或 UI 行为变化。
