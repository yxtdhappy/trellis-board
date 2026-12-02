# 插件架构重构实现报告

日期：2026-12-02

## 范围

父任务 `12-02-plugin-architecture-refactor` 下的 9 个子任务全部完成：

- `12-02-plugin-refactor-baseline`
- `12-02-plugin-refactor-shared-test-support`
- `12-02-plugin-refactor-accounts-core`
- `12-02-plugin-refactor-witops-workbench`
- `12-02-plugin-refactor-witops-core`
- `12-02-plugin-refactor-jenkins-ops`
- `12-02-plugin-refactor-scenario-copilot`
- `12-02-plugin-refactor-acp-dispatch`
- `12-02-plugin-refactor-closeout`

## 主要改动

- 六个可提交插件的入口收敛为薄 `index.js`，业务逻辑移入 `server/services/`，HTTP 路由移入 `server/routes/`，面板资源白名单集中到 `server/routes/panel.js`。
- 面板拆分为 `panel/core/`、`panel/views/`、`panel/dialogs/`，入口 `panel/app.js` 只保留挂载与绑定。
- `witops-core` 的后端模块、面板详情/团队视图分别移入 `server/services/` 与 `panel/views/`。
- `jenkins-ops` 的 Jenkins transport/client 与服务层拆分，保留原 19 条路由与 10 个 capability。
- `scenario-copilot`、`acp-dispatch` 保留原路由、capability、事件与错误码；ACP 合并重复的 run/session/cancel 逻辑。
- 新增 `packages/test-support/plugin-manifest.js`，统一清单校验、握手与插件测试上下文。
- 补充插件面板资源 200 冒烟、manifest 迁移、workbench 首批测试与 witops-core 路由/面板测试。

## 验证

- `yarn test --scope=plugins`：196 tests，195 pass，0 fail，1 skip（真实 ACP）。
- `node_modules/.bin/oxlint plugins`：0 error，127 warning。
- 面板资源测试：`/panel`、`app.js`、`app.css` 及 `panelAssets` 脚本全部 200。
- ego + `localhost:4403` 冒烟：6 个已加载插件运行中，WitOps、Jenkins、统一账号、自动化测试、A2A、Agent 派发面板正常渲染；统一账号新建弹窗正常。
- jscpd：62 clones（基线 64），重复行 664（1.88%）。
- 超 600 行插件 JS 文件：11（基线 14）；入口均 ≤150 行。

## 保留项

- 仍保留 11 个超 600 行文件，主要为 `create-workitems.js`、`scenario.js`、`workbench` 聚合层、`dispatch.js` 等高风险状态机；本轮不强行拆分。
- `plugins/witops-workbench/**` 被根 `.gitignore` 的 `plugins/*` 忽略，保持本地私有，不进入普通提交；其面板冒烟已独立通过。
- 未引入 TypeScript、Vue/React、打包器或 ES module 面板。

## 代码状态

代码在工作区完成并通过验证，等待用户确认提交；本报告随任务制品提交。
