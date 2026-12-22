# 插件架构重构收尾记录

日期：2026-12-02

## 最终验证

| 命令 | 结果 |
| --- | --- |
| `yarn test --scope=plugins` | 196 tests，195 pass，0 fail，1 skip（真实 ACP，按 `TRELLIS_REAL_ACP=1` 条件跳过），227.1s |
| `node_modules/.bin/oxlint plugins` | 0 error，127 warning |
| 面板资源冒烟 | 全部返回 200；各插件 panel asset 测试通过 |
| ego + `localhost:4403` 面板冒烟 | 6 个已加载插件全部运行中；WitOps、Jenkins、统一账号、自动化测试、A2A、Agent 派发面板均正常渲染，无白屏或可见报错；统一账号“新建账号”弹窗正常 |
| `git status --short` | 123 项待 review 改动；最新提交均为 `chore(task): start ...` bookkeeping，无业务代码 commit |

## 静态指标对比

基线记录见 `../12-02-plugin-refactor-baseline/baseline.md`。

| 指标 | 基线 | 收尾 | 说明 |
| --- | --- | --- | --- |
| 超过 600 行的插件 JS 文件 | 14 | 11 | 入口与面板已拆分；witops-core 后端模块已移入 `server/services/`，剩余为测试夹具、未拆业务模块及服务聚合层 |
| jscpd 克隆数 | 64 | 62 | 下降 2；克隆行 664（1.88%），manifest 握手模板已抽公共 helper，ACP 运行记录/会话复用已合并 |
| `index.js`/`panel/app.js` 超 150 行 | 7 个插件均存在 | 0 | 6 个目标插件入口均 ≤150 行 |
| 超大 `onStart` | workbench 1547 / witops-core 1508 / scenario 1210 / acp 705 / jenkins 457 / accounts 326 | 已移出入口；聚合层仍偏大 | `scenario`/`acp`/`jenkins`/`witops-core` 的启动编排集中在单个 service 文件，行为耦合深，后续可按 runtime 注入继续拆 |

剩余超大文件（均保留原行为，未在本轮强行拆分）：

- `plugins/witops-core/server/services/create-workitems.js` 1778 行：Agent API 的保存/幂等/核验状态机，拆分风险高。
- `plugins/scenario-copilot/server/services/scenario.js` 1368 行：CLI、运行、大纲、回归共享同一批闭包状态。
- `plugins/witops-workbench/server/services/workbench.js` 1285 行：工作台运行时聚合。
- `plugins/witops-core/server/services/dispatch.js` 1210 行、`plugins/witops-core/panel/views/team.js` 1131 行、`plugins/witops-core/server/services/core.js` 1118 行。
- `plugins/acp-dispatch/server/services/dispatch.js` 729 行：运行/会话状态机，路由已拆到 `server/routes/index.js`。
- `plugins/jenkins-ops/server/services/jenkins/client.js` 660 行：HTTP/认证/重试集中，资源 API 已拆到 `jobs/builds/queue/artifacts`。

## 已完成的目录落位

- `accounts-core`：`server/{config,http,services,routes}` + `panel/{core,views,dialogs}`。
- `witops-workbench`：`server/{config,helpers,services,routes}` + `panel/{core,views,dialogs}`。
- `witops-core`：`server/{services,routes}` + `panel/{core,views,dialogs}`；入口 28 行、面板入口 8 行。
- `jenkins-ops`：`server/services/jenkins/{client,jobs,builds,queue,artifacts}` + `panel/{core,views,dialogs}`。
- `scenario-copilot`：`server/services/scenario.js` + `panel/{core,views,dialogs}`。
- `acp-dispatch`：`server/services/{dispatch,acp-client}` + `panel/{core,views}`；`/panel/cancel` 与 `/cancel` 共用取消实现。

## 冒烟环境说明

- 当前 dev 实例的 `--plugins-dir` 是 `.worktree/data/plugin-host/dev/plugins`，宿主实际只安装了 6 个插件；`witops-workbench` 不在该实例中，因此未在 `localhost:4403` 进行面板冒烟。
- `witops-workbench` 已通过独立的 panel smoke：9 个面板脚本加载成功，`meta` 正常渲染，无 JS 错误；其代码被根 `.gitignore` 的 `plugins/*` 忽略，保持本地私有，不进入普通提交。
- 测试时曾临时给 iframe 加 `allow-same-origin` 以读取 DOM，验证后已恢复原 sandbox。

## 行为契约

- 路由、capability、事件、错误码、manifest、UI 文案/布局/默认值未改。
- 未引入 TypeScript/Vue/React/打包器/ES module 面板；面板仍为经典脚本 + `panelAssets` 白名单。
- 未新增跨插件直接 import。
- 代码保持未提交，等待用户 review。
- Spec 已同步：`.trellis/spec/backend/plugin-runtime.md` 增加目录分层与入口约定；`plugin-testing.md` 增加清单/握手脚手架与面板资源 200 冒烟要求。

## 回滚点

- 工作提交前基线：`d422f03c4 chore(task): start 12-02-plugin-architecture-refactor`。
- 业务代码未提交，可用 `git diff` / `git status` 整体审阅；回滚时按插件目录恢复 `index.js`、`panel/app.js` 与新增目录。
