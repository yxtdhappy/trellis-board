# 插件重构基线：测试、指标与契约清单

记录时间：2026-12-02
记录范围：`plugins/` 下 7 个插件，重构前状态。

## 1. 测试基线

命令：

```bash
yarn test --scope=plugins
```

结果：

```text
tests 186
pass 185
fail 0
skipped 1
duration_ms 36662.591108
```

跳过项：`plugins/acp-dispatch/test/real.test.js` 的真实 ACP 用例，按现有条件跳过（需要 `TRELLIS_REAL_ACP=1`）。

## 2. Lint 基线

命令：

```bash
node_modules/.bin/oxlint plugins
```

结果：25 warnings，0 errors。主要类别：未使用变量/导入、无效 spread fallback、重复对象键、控制字符正则。重构只要求不新增 error；warning 作为后续清理项，不在基线任务中修复。

## 3. 静态指标基线

| 指标 | 数量 | 说明 |
| --- | ---: | --- |
| 重复代码片段 | 64 | 生产 38、测试 26、跨插件 24 |
| 超大文件（>600 行） | 14 | 见下表 |
| 超大函数（>100 行） | 19 | 见下表 |
| internal-info | 6 | 1 个真实设计文档引用，5 个 HTML/section 与测试 fixture 误报 |
| secrets | 0 | 未发现明文凭据 |
| OSV | 未运行 | 插件没有独立依赖清单 |

超大文件：

| 文件 | 行数 |
| --- | ---: |
| `plugins/witops-workbench/index.js` | 1782 |
| `plugins/witops-core/create-workitems.js` | 1778 |
| `plugins/witops-core/index.js` | 1614 |
| `plugins/witops-workbench/panel/app.js` | 1537 |
| `plugins/scenario-copilot/index.js` | 1462 |
| `plugins/witops-core/dispatch.js` | 1210 |
| `plugins/witops-workbench/panel/team.js` | 1140 |
| `plugins/witops-core/panel/app.js` | 1062 |
| `plugins/jenkins-ops/jenkins-client.js` | 878 |
| `plugins/acp-dispatch/index.js` | 871 |
| `plugins/jenkins-ops/panel/app.js` | 642 |
| `plugins/scenario-copilot/panel/app.js` | 444 |
| `plugins/accounts-core/panel/app.js` | 406 |
| `plugins/acp-dispatch/panel/app.js` | 206 |

超大函数：

| 函数 | 行数 |
| --- | ---: |
| `plugins/witops-workbench/index.js:235 onStart` | 1547 |
| `plugins/witops-core/index.js:106 onStart` | 1508 |
| `plugins/scenario-copilot/index.js:253 onStart` | 1210 |
| `plugins/witops-core/dispatch.js:79 createDispatch` | 1132 |
| `plugins/witops-core/create-workitems.js:713 createAgentWorkitemApi` | 1066 |
| `plugins/acp-dispatch/index.js:166 onStart` | 705 |
| `plugins/jenkins-ops/jenkins-client.js:312 createJenkinsClient` | 567 |
| `plugins/jenkins-ops/index.js:171 onStart` | 457 |
| `plugins/accounts-core/index.js:110 onStart` | 326 |

## 4. 插件契约清单

| 插件 | 版本 | permissions | provides | requires | 路由数 | panels |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| a2a-intake | 1.0.0 | 10 | 0 | 3 | 7 | 1 |
| accounts-core | 1.0.0 | 7 | 1 | 0 | 15 | 1 |
| acp-dispatch | 1.1.0 | 10 | 0 | 0 | 11 | 1 |
| jenkins-ops | 1.0.0 | 7 | 1 | 1 | 19 | 1 |
| scenario-copilot | 0.5.0 | 10 | 1 | 1 | 19 | 1 |
| witops-core | 2.2.0 | 19 | 4 | 3 | 49 | 1 |
| witops-workbench | 1.5.0 | 10 | 1 | 6 | 30 | 1 |

路由数为静态解析结果，包含面板资源路由；`/panel/team.js` 仅在 team 模式注册；`witops-core` 的 `/panel/${name}` 模板已展开为具体资源。

### a2a-intake

- manifest: `a2a-intake/plugin.json`
- provides: 无
- requires: trellis.repositories (3 methods); trellis.capabilities (2 methods); trellis.projects (1 methods)
- panels: a2a-intake → /panel
- routes (7):

```text
GET /.well-known/agent-card.json
GET /.well-known/agent.json
GET /config
POST /a2a
GET /panel
GET /panel/app.js
GET /panel/app.css
```

### accounts-core

- manifest: `accounts-core/plugin.json`
- provides: accounts.credentials (3 methods)
- requires: 无
- panels: accounts-core → /panel
- routes (15):

```text
GET /presets
GET /status
GET /accounts
POST /accounts
DELETE /accounts
POST /accounts/password
DELETE /accounts/password
GET /systems
POST /systems
DELETE /systems
GET /panel
GET /panel/app.js
GET /panel/app.css
GET /panel/widget/credentials-widget.js
GET /panel/widget/credentials-widget.css
```

### acp-dispatch

- manifest: `acp-dispatch/plugin.json`
- provides: 无
- requires: 无
- panels: agent → /panel
- routes (11):

```text
GET /panel
GET /panel/app.js
GET /panel/app.css
GET /panel/data
POST /panel/prompt
POST /panel/cancel
GET /status
GET /executions
POST /runs
POST /dispatch
POST /cancel
```

### jenkins-ops

- manifest: `jenkins-ops/plugin.json`
- provides: jenkins.ops (10 methods)
- requires: accounts.credentials (1 methods)
- panels: jenkins-ops → /panel
- routes (19):

```text
GET /panel
GET /panel/app.js
GET /panel/app.css
GET /status
GET /credentials
POST /settings
POST /password
POST /password/clear
GET /param-values
GET /jobs
GET /job
POST /build
GET /build
GET /log
POST /build/stop
GET /queue
POST /queue/cancel
GET /artifacts
GET /artifact
```

### scenario-copilot

- manifest: `scenario-copilot/plugin.json`
- provides: scenario.copilot (16 methods)
- requires: trellis.projects (1 methods)
- panels: scenario-copilot → /panel
- routes (19):

```text
GET /panel
GET /defaults
GET /outlines
POST /outlines/generate
POST /outlines/save
POST /outlines/resolve
POST /outlines/associate
GET /tasks
GET /history
POST /runs
GET /run
POST /cancel
POST /runs/resume
GET /regressions
POST /regressions
POST /regressions/cancel
POST /regressions/preflight
GET /app.js
GET /app.css
```

### witops-core

- manifest: `witops-core/plugin.json`
- provides: witops.workitems (7 methods); witops.worklogs (1 methods); witops.actions (3 methods); witops.dispatch (8 methods)
- requires: accounts.credentials (1 methods); trellis.projects (5 methods); trellis.user (1 methods)
- panels: witops-core → /panel
- routes (49):

```text
GET /panel
GET /panel/${name}
POST /session/open
GET /project-space
GET /project-tasks
GET /children
GET /users
GET /iterations
GET /item-detail
GET /prefs
PUT /prefs
GET /mine
GET /filters
GET /tasks
POST /refresh
GET /auth
GET /credentials
GET /session
POST /session
DELETE /session
POST /login
POST /logout
GET /projects
GET /developers
PUT /developer-bindings
POST /dispatch/preview
POST /dispatch
POST /sync
GET /imported
GET /executions
GET /status
GET /agent/status
GET /agent/requirement
GET /agent/catalog/projects
GET /agent/catalog/modules
GET /agent/catalog/users
GET /agent/catalog/dictionaries
GET /agent/flows
POST /agent/preview
POST /agent/create
GET /agent/operation
POST /agent/link
GET /panel/app.js
GET /panel/app.css
GET /panel/detail.js
GET /panel/detail.css
GET /panel/sanitize-html.js
GET /panel/link-badge.js
GET /panel/team.js (team mode only)
```

### witops-workbench

- manifest: `witops-workbench/plugin.json`
- provides: witops.workbench (19 methods)
- requires: trellis.capabilities (1 methods); trellis.projects (3 methods); witops.workitems (7 methods); witops.worklogs (1 methods); scenario.copilot (15 methods); jenkins.ops (4 methods)
- panels: witops-workbench → /panel
- routes (30):

```text
GET /panel
GET /panel/app.js
GET /panel/app.css
GET /watchlist
GET /settings
POST /settings
POST /watchlist
POST /resolve
GET /summary
POST /refresh
GET /test-defaults
GET /trellis-tasks
GET /tests
POST /tests
POST /tests/outline
GET /tests/outline
POST /outlines/associate
POST /regressions
GET /regressions/preflight
POST /regressions/preflight
GET /projects
GET /features
GET /ci
GET /ci/jobs
POST /ci/trigger
GET /ci/log
GET /mine
GET /requirements/detail
GET /runs/detail
POST /runs/cancel
```

## 5. 面板资源冒烟

新增/补充的冒烟测试：

- `plugins/a2a-intake/test/index.test.js`
- `plugins/accounts-core/test/index.test.js`
- `plugins/jenkins-ops/test/index.test.js`
- `plugins/scenario-copilot/test/panel-assets.test.js`
- `plugins/witops-workbench/test/panel-assets.test.js`
- `plugins/witops-core/test/detail-routes.test.js`（补充 `link-badge.js`）
- `plugins/acp-dispatch/test/index.test.js`（已有面板资源测试，沿用）

断言：`GET /api/plugins/<id>/panel`、`panel/app.js`（或插件声明的等价路径）、`panel/app.css` 返回 200，内容非空，content-type 匹配。未引入 DOM 测试依赖。

## 6. 结论

- 基线测试全绿；唯一 skip 是既有真实 ACP 用例。
- Lint 无 error，warning 记录在案。
- 债务集中在 `witops-core`、`witops-workbench`、`scenario-copilot` 的超大入口与面板脚本，以及跨插件复制。
- 后续拆分以本文件的测试结果、路由清单和 manifest 清单作为行为对照。
