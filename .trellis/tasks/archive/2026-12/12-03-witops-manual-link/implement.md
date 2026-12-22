# 实施：witops-core 手动关联 Trellis 任务（DB 为准）

前置：`prd.md` / `design.md` 已评审通过，`task.py start` 后按顺序执行。

## 1. 宿主：身份统一为 `uid || id`

- [x] `packages/server/plugins/task-service.js:102 toTaskDto()`
  - 增加 `taskId: task?.id ?? null`、`uid: task?.uid ?? null`。
- [x] `packages/server/team/snapshot/shared.js`
  - 新增 `taskUidFromJson(content)`：优先 `uid`，回退 `taskIdFromJson(content)`。
- [x] `packages/server/team/snapshot/apply.js:195`
  - `taskUid` 改为 `taskUidFromJson(file.content) || before?.task_id || null`。
  - 文件删除时 `revokeTaskExternalRefs(db, { taskUid, taskKey: `${space.project_id}::${file.taskDir}`, timestamp })`。
- [x] `packages/server/team/external-refs/derive.js`
  - `revokeTaskExternalRefs` 支持 `taskKey`，SQL 改为
    `WHERE (task_uid = ? OR task_key = ?) AND state IN ('reserved','active')`。
  - `live.task_uid !== uid` 时，若 `live.task_key === taskKey` 则改写 `task_uid`，否则走原冲突。
  - 新增 prepared statement `updateExternalRefTaskUid`。
- [x] `plugins/witops-core/server/services/dispatch.js:756`
  - `taskUid: created?.uid || created?.taskId || taskKey`。
- [x] 测试：
  - `packages/server/test/plugin-external-refs.test.js`：旧 slug 行按 taskKey 改写、删除按 taskKey 撤销。
  - `packages/server/test/plugin-boundary.test.js`：`ctx.tasks.create` 返回 `uid/taskId`。

验证：

```bash
yarn test --scope=server --file plugin-external-refs
yarn test --scope=server --file plugin-boundary
```

## 2. 宿主：`updateMeta` 支持 `meta.witops: null`

- [x] `packages/server/plugins/task-service.js:247`
  - `patch.witops === null` 时 `delete nextMeta.witops`，跳过对象校验与身份冲突检查。
  - `undefined` / 对象路径保持原行为。
- [x] `packages/server/test/plugin-boundary.test.js`
  - `updateMeta({ meta: { witops: null } })` 后 `meta.witops` 不存在。
  - 同时传 `external` 时数组正常替换。
  - 对象路径的身份冲突保护仍生效。
- [x] `.trellis/spec/backend/plugin-runtime.md` §5 / §8 补充 `meta.witops: null` 语义。

验证：

```bash
yarn test --scope=server --file plugin-boundary
```

## 3. 宿主：新增 `ctx.tasks.search`

- [x] `packages/server/plugins/task-service.js`
  - 新增 `search({ repositoryId, query, includeArchived, limit })`。
  - 查 `sync_task_index`，按 `task_key` 去重（多 task space 取 `last_activity_at` 最新）。
  - `archived` 行从 `sync_archive_file.content_text` 解析 `uid`；活跃行从
    `sync_task_space_file.content_text`；取不到回退 `execution_task_key` 末段。
  - 索引无行时回退 `list({ repositoryId, includeArchived })`。
  - 返回 `{ items, total, truncated }`，`items[]` 含
    `taskUid/taskKey/projectId/relativeDir/title/status/assignee/archived`。
- [x] `packages/server/plugins/sdk.js`
  - `tasks` 增加 `search: (params = {}) => call('task/search', params)`。
- [x] `packages/server/plugins/protocol.js`
  - `PERMISSION_BY_METHOD` 增加 `'task/search': 'tasks:read'`。
- [x] `packages/server/plugins/supervisor.js`
  - `task/search` 分支：`scope === 'all'` 时额外要求 `tasks:read:all`；调用 `this.tasks.search(params)`。
- [x] 新增 `packages/server/test/plugin-task-search.test.js`
  - 活跃/归档行、`includeArchived` 开关、uid 解析、索引为空回退、`tasks:read` 权限。

验证：

```bash
yarn test --scope=server --file plugin-task-search
yarn test --scope=server --file plugin-boundary
```

## 4. 宿主：`external.claim` 支持 `archived`

- [x] `packages/server/team/external-refs/service.js:181`
  - 参数增加 `archived = false`。
  - INSERT/UPDATE 写 `task_external_ref.archived`。
  - `existing.task_uid !== uid` 时，若 `existing.task_key === taskKey` 则改写 `task_uid`，否则冲突。
- [x] `packages/server/plugins/supervisor.js` `external/claim`
  - 透传 `archived: params.archived === true`。
- [x] 测试：`plugin-external-refs` 覆盖 archived 写入、旧行改写。

验证：

```bash
yarn test --scope=server --file plugin-external-refs
```

## 5. 插件：`manual-link.js`

- [x] 新建 `plugins/witops-core/server/services/manual-link.js`
  - `createManualLink({ ctx, config, links, provider, session, client, fetchItem, logger })`
  - `listTasks` / `link` / `unlink`，错误用 `ManualLinkError(status, code, message, detail)`。
- [x] 复用 `server/services/detail.js:fetchDetail()` + `core.js:normalizeItem()`，通过 `fetchItem`
  回调注入，避免服务模块反向依赖 `core.js`。
- [x] `listTasks`：优先 `ctx.tasks.search`，回退 `ctx.tasks.list`；用 `provider.list({})` 建占用映射；
  默认 200 条、最大 500，返回 `truncated`。
- [x] `link`：按 design.md §5.3：resolveTask → 占用检查 → claim（带 `archived`）→
  活跃任务 best-effort 镜像 → 返回 `syncStatus/mirrorError`。
- [x] `unlink`：按 design.md §5.4：文件清理 → unbind；归档只 unbind；`externalUnbound` 语义。
- [x] `linksSource` 默认值：
  - `plugins/witops-core/server/services/core.js` `DEFAULTS` 增加 `linksSource: 'shadow'`。
  - `plugins/witops-core/server/services/links.js` 默认值改为 `'shadow'`。

## 6. 插件：路由

- [x] `plugins/witops-core/server/services/core.js`
  - 创建 `manualLink` 实例并放进 `routesApi`。
- [x] `plugins/witops-core/server/routes/index.js`
  - `GET /trellis-tasks`
  - `POST /link`
  - `DELETE /link`
  - `/item-detail` 响应增加 `trellisTasks: await links.forItem(item)`
- [x] 错误映射：`ManualLinkError` 用自身 status；其余走 `failure(error)`。

验证：

```bash
yarn test --scope=plugins --file witops-core
```

## 7. 插件 L3 测试

- [x] 新建 `plugins/witops-core/test/manual-link.test.js`
  - 使用 `createHarness` + `createTaskRepository` + `createWitopsFixture`。
  - 覆盖：
    - `GET /trellis-tasks`：活跃 + 归档、搜索、占用字段、`truncated`；
    - `POST /link` 活跃任务：DB claim + `task.json.meta.witops` + `meta.external`；
    - `POST /link` 归档任务：只 claim，`updateMeta` 未被调用；
    - `updateMeta` 抛错：返回 `syncStatus="db-only"`，DB 行保留；
    - 需求 `type=3` 的 `businessId === storyId`；
    - 幂等重复关联；
    - 目标任务已占用 409、工作项已关联 409、外部冲突 409；
    - `DELETE /link` 活跃：文件清理 + unbind；归档：只 unbind；
    - `externalUnbound:false` 分支。
- [x] 归档分支通过注入 `ctx.tasks.search` stub 提供 `taskUid/taskKey/archived`；
      夹具不足时扩展 `plugins/witops-core/test/fixtures/witops-fixture.js`。

## 8. 面板：关联弹窗

- [x] 新建 `plugins/witops-core/panel/dialogs/link.js`（经典脚本，`global.WitopsLinkDialog`）。
- [x] `plugins/witops-core/panel/index.html`
  - 加 `tb-dialog#link-dialog` 结构与样式挂点；
  - 在 `views/detail.js` 之后引入 `dialogs/link.js`。
- [x] `plugins/witops-core/panel/core/state.js`
  - 创建 `linkDialog` 实例；提供 `openLinkDialog(item)`。
- [x] `plugins/witops-core/panel/views/detail.js`
  - 渲染 `trellisTasks` 区块（含归档标记）+ 「解除关联」；
  - `#detail-link` 按钮打开关联弹窗；
  - 关联/解除后 `open(current, { force: true })`；
  - `externalUnbound:false` 时提示重试。
- [x] `plugins/witops-core/panel/views/board.js`
  - 未关联行操作列加「关联」按钮；
  - 成功后 `void load(true)` 刷新 Trellis 列。
- [x] `plugins/witops-core/panel/app.css`
  - 只加任务列表/选中态/禁用态/归档徽标样式，复用现有 `tb-*` 与 `detail-*` 变量。

## 9. 面板测试

- [x] 新建 `plugins/witops-core/test/panel-link.test.js`
  - 复用 `test/panel-detail.test.js` 的 FakeNode/FakeDialog 方式。
  - 覆盖：任务列表渲染、归档徽标、占用项 disabled、成功关闭并回调、
    失败展示错误且保留弹窗、`db-only` 提示。

## 10. 文档

- [x] `plugins/witops-core/README.md`
  - 增加「手动关联」小节：入口、DB 为准、活跃任务镜像、归档任务只写 DB、冲突策略、解除语义。
  - 更新 `linksSource` 默认值说明。
- [x] `.trellis/spec/backend/plugin-runtime.md`
  - `ctx.tasks.search` 能力、`meta.witops: null` 语义。

## 11. 回归与验收

```bash
yarn test --scope=plugins --file witops-core
yarn test --scope=server --file plugin-boundary
yarn test --scope=server --file plugin-external-refs
yarn test --scope=server --file plugin-task-search
yarn format:check
```

手工验收（2026-12-03，4401 dev + 4517 plugin-host 指向主工作树，ego 浏览器）：

- [x] 打开面板 → 选一条未关联工作项 → 关联到活跃任务 → Trellis 列立即出现，`task.json` 有
      `meta.witops` 与 `meta.external`；DB 行 `task_key=trellis-board::12-03-witops-manual-link`。
- [x] 打开「包含归档任务」→ 选一条归档任务 → 关联成功；归档 `task.json` 未被修改，面板显示
      「已归档」，提示「归档任务只写数据库」。
- [x] 打开详情 → 看到关联任务 → 解除 → 列表恢复「关联」；活跃任务 DB 行 `revoked`、
      `meta.witops` 删除；归档任务 DB 行 `revoked`、文件未动。
- [x] 关联一条已被其他工作项占用的任务 → 弹窗提示占用方（「已关联 T174732」）并禁用；
      直接 POST 返回 409 `TRELLIS_TASK_OCCUPIED` / `WITOPS_ITEM_LINKED`。
- [x] 重复关联同一对 → 成功且只显示一个徽标。
- [ ] 关联后让 Agent 上传一次快照 → DB 不出现 conflict（留待下一次真实上传观察）。

验收中发现并修复：

- `server/routes/panel.js` 的 `panelAssets` 白名单漏登记 `dialogs/link.js`，导致
  `window.WitopsLinkDialog` 未定义、点击「关联」无反应；已补登记并加 `index.test.js` 用例。
- `ctx.tasks.list` 返回的 `taskKey` 前缀是仓库 id，`ctx.tasks.search`/索引是项目名，同一任务
  会出现两个徽标；`links` 改为按 `taskUid` 合并，占用判断也改用 `taskUid`。
- `ctx.tasks.get({ taskKey })` 原先只接受仓库 id；`findRepository` 现在同时接受 id 与名称，
  这样索引返回的 `<项目名>::<目录>` 也能反查。

## 12. 提交与归档

- [ ] 工作提交包含：
      `plugins/witops-core/**`、
      `packages/server/plugins/task-service.js`、
      `packages/server/plugins/sdk.js`、
      `packages/server/plugins/protocol.js`、
      `packages/server/plugins/supervisor.js`、
      `packages/server/team/external-refs/service.js`、
      `packages/server/team/external-refs/derive.js`、
      `packages/server/team/snapshot/shared.js`、
      `packages/server/team/snapshot/apply.js`、
      `packages/server/test/plugin-boundary.test.js`、
      `packages/server/test/plugin-external-refs.test.js`、
      `packages/server/test/plugin-task-search.test.js`、
      `packages/server/test/plugin-task-key.test.js`、
      `plugins/witops-core/server/routes/panel.js`、
      `plugins/witops-core/test/links.test.js`、
      `plugins/witops-core/test/manual-link-unit.test.js`、
      `plugins/witops-core/test/panel-link.test.js`、
      `.trellis/spec/backend/plugin-runtime.md`、
      本任务目录 `.trellis/tasks/12-03-witops-manual-link/`。
- [ ] 跑 `task.py validate` 与 `task.py archive`；确认归档提交只记录任务目录改名。

## 回滚点

- 步骤 1-4 是宿主增量，可分别回滚；回滚 uid 时把 `taskUid` 恢复为 `task.json.id`。
- 步骤 5-9 可整体删除；`linksSource` 改回 `file` 即恢复旧读取行为。
- 归档任务只写 DB 的分支不依赖文件结构，回滚不影响已有归档数据。
