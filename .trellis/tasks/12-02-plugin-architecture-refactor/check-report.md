---
mode: inline-self-check
agent: main-session
session: plugin-refactor-closeout
base: 539a39f857fd63133d29d566546593d62071fda0
scope: plugins,packages/test-support/plugin-manifest.js
diff: sha256:f3be4128f9c3be6b9070eacb534edf1f6aa2d8a6d48a5e8928e04ff6cf6b5589
---
# 插件架构重构检查报告

## Conclusion

本次重构以“行为不变、目录分层、入口变薄”为目标，已完成并通过插件级测试、静态检查、面板资源冒烟和 ego 浏览器冒烟。未发现 P0/P1 回归；保留项均为已知的大文件聚合层和本地私有插件不同步问题。

## Acceptance Mapping

| 验收项 | 结论 | 证据 |
| --- | --- | --- |
| 六个可提交插件使用标准目录 | PASS | 各插件均有 `server/{services,routes}` 与 `panel/{core,views,dialogs}`；入口 `index.js`/`panel/app.js` 均 ≤150 行 |
| 路由、capability、事件、错误码不变 | PASS | 各插件入口测试、manifest 测试、路由测试通过；ACP/scenario/jenkins 仍为原路由数与 capability 数 |
| 面板资源可加载 | PASS | 各插件 `panel-assets.test.js`/资源测试覆盖 `/panel`、`app.js`、`app.css` 及 `panelAssets` 脚本，全部 200 |
| 清单/握手测试复用公共脚手架 | PASS | 5 个插件的 `manifest.test.js` 已迁移到 `packages/test-support/plugin-manifest.js`；相关测试通过 |
| 面板拆分后实际浏览器可用 | PASS | ego 打开 `localhost:4403`，WitOps/Jenkins/统一账号/自动化测试/A2A/Agent 派发面板正常；统一账号新建弹窗正常 |
| 不引入 TS/Vue/构建步骤 | PASS | 面板仍为 classic script，HTML 脚本顺序固定；未新增构建配置或跨插件 import |
| 最终测试与静态检查 | PASS | 196 tests / 195 pass / 1 skip；oxlint 0 error |
| 重构后规模下降 | PASS | 超 600 行文件 14→11；克隆 64→62；入口超 150 行 7→0 |

## Findings (not fixed)

- P3：`witops-core/server/services/create-workitems.js`、`scenario-copilot/server/services/scenario.js`、`witops-workbench/server/services/workbench.js` 等聚合层仍超过 600 行；本轮优先保证行为不变，不做高风险二次拆分。
- P3：`plugins/witops-workbench/**` 被 `.gitignore` 的 `plugins/*` 忽略，当前 dev 实例也未同步该插件；无法通过普通提交纳入仓库，已保留本地并单独完成面板冒烟。
- P3：全量插件测试在宿主高负载时可能因进程启动慢超过默认超时；本次最终运行使用足够超时并通过，未修改测试框架默认值。

## Verification

- `yarn test --scope=plugins`：196 tests，195 pass，0 fail，1 skip（`TRELLIS_REAL_ACP=1` 条件跳过），227.1s。
- `node_modules/.bin/oxlint plugins`：0 error，127 warning。
- `git diff --check`：PASS。
- 面板资源 200 冒烟：PASS。
- ego + `localhost:4403` 面板冒烟：PASS（6 个已加载插件；workbench 未在该 dev 实例中）。

## Residual Risk

- workbench 未在当前 dev 实例加载，无法通过同一实例验证其运行时；已用独立 panel smoke 验证其面板脚本。
- 大文件聚合层仍可能存在后续维护成本，但不影响本次行为契约。
- 本次为主会话自检，独立 check 代理未运行；上线前仍建议按 Phase 3.4 的提交审查流程复核。