# 现有插件清单与拆分目标

## 当前规模

| 插件 | `index.js` 行数 | `onStart` 行数 | 路由数 | 面板 `app.js` 行数 | 测试文件数 | 主要文件 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `a2a-intake` | 约 470 | 约 350 | 5 | 37 | 2 | `index.js` |
| `accounts-core` | 约 440 | 326 | 15 | 406 | 2 | `index.js`、`panel/widget/credentials-widget.js` |
| `acp-dispatch` | 871 | 705 | 11 | 206 | 3 | `index.js`、`acp-client.js` |
| `jenkins-ops` | 628 | 457 | 19 | 642 | 3 | `index.js`、`jenkins-client.js` |
| `scenario-copilot` | 1462 | 1210 | 18 | 444 | 2 | `index.js` |
| `witops-core` | 1614 | 1508 | 42 | 1062 | 11 | `index.js`、`dispatch.js`、`create-workitems.js`、19 个 JS 文件 |
| `witops-workbench` | 1782 | 1547 | 30 | 1537 | 0 | `index.js`、`link-parser.js` |

说明：`index.js` 行数来自静态扫描统计；`onStart` 行数来自静态扫描的函数统计；路由数为 `ctx.http.route` / `ctx.http.public` 计数。

## 目标形态

### `witops-workbench`

优先级：最高（体量最大、0 测试、30 条路由）。

```text
plugins/witops-workbench/
├── index.js
├── server/
│   ├── config.js
│   ├── state.js
│   ├── routes/
│   │   ├── index.js
│   │   ├── watch.js
│   │   ├── tests.js
│   │   ├── regressions.js
│   │   ├── ci.js
│   │   └── settings.js
│   ├── services/
│   │   ├── watchlist.js
│   │   ├── test-targets.js
│   │   ├── outline.js
│   │   ├── regression.js
│   │   └── ci.js
│   └── capabilities/
│       └── index.js
├── panel/
│   ├── app.js
│   ├── core/
│   │   ├── store.js
│   │   ├── bridge-api.js
│   │   ├── dom.js
│   │   └── format.js
│   ├── views/
│   │   ├── watch.js
│   │   ├── mine.js
│   │   ├── tasks.js
│   │   └── ci.js
│   ├── dialogs/
│   │   ├── test.js
│   │   ├── outline.js
│   │   ├── regression.js
│   │   ├── settings.js
│   │   └── detail.js
│   └── components/
└── test/
```

### `witops-core`

优先级：高（42 条路由；领域模块已有，入口仍过大）。

```text
plugins/witops-core/
├── index.js
├── server/
│   ├── routes/
│   │   ├── index.js
│   │   ├── items.js
│   │   ├── session.js
│   │   ├── projects.js
│   │   ├── dispatch.js
│   │   └── agent.js
│   ├── services/
│   │   └── （复用现有 auth.js、dispatch.js、create-workitems.js、mapper.js 等）
│   └── capabilities/
│       └── index.js
├── panel/
│   ├── app.js
│   ├── core/
│   ├── views/
│   │   ├── list.js
│   │   ├── filters.js
│   │   ├── projects.js
│   │   └── developers.js
│   ├── dialogs/
│   │   ├── preview.js
│   │   └── create.js
│   └── components/
└── test/
```

`panel/detail.js`、`panel/sanitize-html.js`、`panel/link-badge.js` 已经是独立文件，保留并归入对应目录。

### `jenkins-ops`

优先级：中高（客户端 878 行、面板 642 行）。

```text
plugins/jenkins-ops/
├── index.js
├── server/
│   ├── routes/
│   │   ├── index.js
│   │   ├── settings.js
│   │   ├── jobs.js
│   │   ├── builds.js
│   │   └── queue.js
│   └── services/
│       └── jenkins/
│           ├── client.js
│           ├── jobs.js
│           ├── builds.js
│           ├── queue.js
│           └── artifacts.js
├── panel/
│   ├── app.js
│   ├── core/
│   ├── views/
│   │   ├── connection.js
│   │   ├── jobs.js
│   │   ├── job.js
│   │   ├── build.js
│   │   └── settings.js
│   └── dialogs/
└── test/
```

### `scenario-copilot`

优先级：中高（`onStart` 1210 行）。

```text
plugins/scenario-copilot/
├── index.js
├── server/
│   ├── routes/
│   │   ├── index.js
│   │   ├── runs.js
│   │   ├── outlines.js
│   │   └── regressions.js
│   └── services/
│       └── scenario/
│           ├── process.js
│           ├── runs.js
│           ├── outlines.js
│           └── regressions.js
├── panel/
│   ├── app.js
│   ├── core/
│   ├── views/
│   │   ├── tasks.js
│   │   ├── runs.js
│   │   └── detail.js
│   └── dialogs/
│       └── outline.js
└── test/
```

### `accounts-core`

优先级：中（面板 406 行，两个 Tab 已相对独立）。

```text
plugins/accounts-core/
├── index.js
├── server/
│   ├── routes/
│   │   ├── index.js
│   │   ├── accounts.js
│   │   ├── systems.js
│   │   └── credentials.js
│   └── services/
│       └── accounts.js
├── panel/
│   ├── app.js
│   ├── core/
│   ├── views/
│   │   ├── accounts.js
│   │   └── systems.js
│   ├── dialogs/
│   └── widget/
│       └── credentials-widget.js
└── test/
```

### `acp-dispatch`

优先级：中（后端 705 行，存在两条重复派发路径）。

```text
plugins/acp-dispatch/
├── index.js
├── server/
│   ├── routes/
│   │   ├── index.js
│   │   ├── dispatch.js
│   │   └── runs.js
│   └── services/
│       ├── acp-client.js
│       ├── sessions.js
│       └── runs.js
├── panel/
│   ├── app.js
│   ├── core/
│   ├── views/
│   │   ├── runs.js
│   │   └── detail.js
│   └── dialogs/
└── test/
```

### `a2a-intake`

优先级：低。面板 37 行，入口约 470 行，暂保持扁平；超过 300 行或 5 条路由后再升级。
