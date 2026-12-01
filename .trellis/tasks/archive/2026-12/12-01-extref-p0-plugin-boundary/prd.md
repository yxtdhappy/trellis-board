# PRD：P0 插件边界收窄

父任务：`12-01-external-ref-primitive`。范围：后端（`packages/server`），无 UI。

## 背景

插件拿到的上下文比声明的权限更宽：`ctx.env` 直通 `process.env`（可读 `TRELLIS_LOCAL_PLUGIN_SECRET`、
`TRELLIS_LOCAL_PLUGIN_TOKEN`），`ctx.tasks.list` 不带 `repositoryId` 时扫全盘 `.trellis`，
`ctx.store` 无配额，`ctx.tasks.updateMeta` 不校验键。外部引用原语要在这样的边界上开放写能力，
必须先把越权面收窄。

## 范围

1. `ctx.env` 改为 manifest 白名单：`plugin.json.env: string[]`，宿主只注入声明键；
   未声明的读取返回 `undefined`。现状核对：`plugins/*/index.js` 中 `ctx.env` 零使用。
2. `ctx.store` 配额：单插件默认 5MB / 1000 键，超限抛 `PLUGIN_STORE_QUOTA`；
   配额可由宿主配置覆盖；超限打审计事件。
3. `ctx.tasks.list` 显式 scope：默认只扫当前 `repositoryId`；跨项目必须 `scope: 'all'`
   且持 `tasks:read:all`，并写审计。改造三处既有调用点：
   `plugins/witops-workbench/index.js:786`、`plugins/scenario-copilot/index.js:1372`、
   `plugins/witops-core/links.js:23`。
4. `ctx.tasks.updateMeta` 键校验：只允许平台命名空间（`witops`、`external`）与插件自声明键；
   其它键抛 `PLUGIN_META_FORBIDDEN`。

## 验收

| # | 验收 |
|---|---|
| AC1 | 未声明 `env` 的插件读 `ctx.env.TRELLIS_LOCAL_PLUGIN_SECRET` 得到 `undefined` |
| AC2 | 声明了 `env: ["WITOPS_BASE_URL"]` 的插件能读到该值，其它变量仍为空 |
| AC3 | `ctx.store` 写入超配额抛 `PLUGIN_STORE_QUOTA`，已有数据不被破坏 |
| AC4 | `ctx.tasks.list()` 默认只返回当前 repository；`scope:'all'` 无权限时 403 |
| AC5 | 三处既有调用点改造后行为不变（插件测试 179 项全绿） |
| AC6 | `updateMeta({ witops: … })` 允许，`updateMeta({ foo: … })` 拒绝并给出可读错误 |

## 依赖 / 不做

- 无前置依赖；必须先于父任务其它子任务合入。
- 不做插件沙箱化（不引入 vm/worker 隔离）、不改权限模型本身。
