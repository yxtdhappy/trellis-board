# 研究：现有 WitOps ↔ Trellis 关联链路

调查时间：2026-12-03。结论只记录事实与约束，决策见 `prd.md` / `design.md`。

## 1. 写入链路

### 1.1 自动创建（面板下发 / 同步）

- `plugins/witops-core/server/services/dispatch.js:712 createTaskRecord()`
  - 先用 `ctx.tasks.create({ ..., meta: { witops } })` 建任务；
  - 再 `provider.claim({ projectId, taskUid: taskKey, taskKey, type, businessId, payload })`；
  - 成功后 `ctx.tasks.updateMeta({ meta: { ...meta, external: [{ namespace, ref, payload }] } })`。
  - 认领失败只 `ctx.log.warn`，不阻断建任务（`dispatch.js:782`）。

### 1.2 Agent 创建 API

- `plugins/witops-core/server/services/create-workitems.js:1042 linkOperation()`
  - 要求 `stage ∈ {completed, linkPending}`；
  - 只写 `meta.witops`，**不调用** `provider.claim`；
  - 写失败转 `linkPending`，身份字段冲突抛 `TRELLIS_META_CONFLICT`。

## 2. 读取链路

- `plugins/witops-core/server/services/links.js`
  - `load()`（:57）从 `ctx.tasks.list({ includeArchived: true, scope: 'all' })` 读 `meta.witops`，
    建 `byBusinessId` / `byStoryId` 两个索引；
  - `linksSource` 配置：`file`（默认）/ `shadow` / `server`；
  - `forItem()`（:144）：`type=3` 时同时查 `byStoryId`，否则查 `byBusinessId`；
  - `find()`（:154）：`type=3` 时同样合并 `byStoryId`。
- `plugins/witops-core/server/services/core.js:369 mine()`
  - 每个列表项 `item.trellisTasks = await links.forItem(item)`；
  - 面板 `panel/views/board.js:80` 渲染 Trellis 列与 `WitopsLinkBadge`。
- `plugins/witops-core/server/routes/index.js:193 GET /item-detail` 目前**不返回** `trellisTasks`。

## 3. 平台级外部引用

- ref 规则：`server/services/provider.js:refOf()`
  - `type=3` → `requirement:<id>`；其余 → `workitem:<id>`。
- 唯一性：`packages/server/team/external-refs/service.js:181 claimExternalRef()`
  - `(namespace, ref)` 在 `reserved/active` 状态下全局唯一；
  - 同一 `taskUid` 重复认领幂等；被其他任务持有抛 409 `EXTERNAL_REF_CONFLICT`；
  - 同一任务同一 namespace 只能有一条 live 关联，换 ref 会先撤销旧行。
- 解绑：`service.js:323 unbindExternalRef()`，已 revoked 返回 `{ unbound: false }`。
- 宿主能力：`packages/server/plugins/sdk.js` → `ctx.external.*`；
  `plugin.json` 已声明 `externalNamespaces: ["witops@prod"]` 与 `external:read/write`。

## 4. 宿主任务写入限制

- `packages/server/plugins/task-service.js:247 updateMeta()`
  - `meta` 键白名单：`witops` / `external` / `agent`；
  - `meta.witops` 按对象合并，已存在的 `type/businessId/code/storyId/storyCode` 不允许改值；
  - `meta.external` 必须是数组，**整数组替换**；
  - 当前**没有**删除 `meta.witops` 的路径（`patch.witops` 必须是对象）。
- `list()`（:416）：单次上限 `MAX_TASKS_PER_LIST = 500`，必须带 `repositoryId` 或 `scope: 'all'`。
- `get()`（:343）：返回 `taskKey/projectId/relativeDir/title/status/assignee/meta/archived/files`。
- 规范：`.trellis/spec/backend/plugin-runtime.md` §5 / §8。

## 5. 面板与测试

- 面板是经典脚本：`panel/index.html` 按顺序引入 `bridge.js`、`ui.js`、`detail.js`、`state.js`、
  `helpers.js`、`board.js`、`projects.js`、`preview.js`、`dispatch.js`、`events.js`、`app.js`。
- `bridge` 提供 `get/post/put/delete/request`（`packages/server/plugin-ui/v1/bridge.js:149-153`）。
- `tb-dialog` 通过 `ok` / `close` 事件通信，没有 busy 状态（`plugin-ui/v1/ui.js:238`）。
- 面板测试用手写 FakeNode/FakeDialog：`plugins/witops-core/test/panel-detail.test.js:1`。
- L3 测试用 `createHarness` + `startHttpServer` + `createWitopsFixture`：
  `plugins/witops-core/test/index.test.js:24`。
- 宿主边界测试：`packages/server/test/plugin-boundary.test.js:111`。

## 6. 关键约束

1. `links.forItem()` 对需求会把所有 `storyId` 相同的子任务都算进来，不能用来判断
   「该需求本身是否已关联」；必须按 `businessId === id` 过滤。
2. `updateMeta` 的 `external` 是整数组替换，写入前必须保留其他 namespace 条目。
3. `updateMeta` 无法删除 `meta.witops`，解除关联需要宿主小改。
4. 需求（type=3）的 `meta.witops` 约定是 `businessId = storyId = 需求 id`（`mapper.js:306`）。
5. 平台外部引用全局唯一，所以「一个工作项 ↔ 一个 Trellis 任务」是硬约束；需求下的子任务
   通过 `storyId` 展示，不占用 `requirement:<id>`。

## 7. DB 是派生层，不是写入入口

- `packages/server/team/external-refs/derive.js:107 deriveTaskExternalRefs()` 是文件 → DB 的唯一派生函数。
- 唯一调用方是 `packages/server/team/snapshot/apply.js:199`，只在 Agent 上传快照时执行。
- `meta.external` 缺失时 `externalEntriesOf()` 返回 `null`，DB 行不动；`meta.external: []` 才是显式撤销。
- 结论：插件写 `task.json` 只是给派生层提供输入，不是直接写 DB；手动关联要立刻生效，必须直接走
  `ctx.external.claim`。

## 8. 归档任务的真实链路

- Agent 批次包含归档路径时，`packages/server/team/snapshot/shared.js:24 rejectArchiveGroups()` 直接 409
  `ARCHIVE_SYNC_SERVER_MANAGED`。
- 桌面端归档后本地活跃副本被清理：`packages/desktop/src-tauri/src/agent/task_sync/upload.rs:207`
  注释「本地活跃副本已不存在（归档移出后的常态）」。
- 服务端从 `trellis-archive` 分支导入 `sync_archive_file`（`packages/server/team/archive-git-store.js`），
  不写工作区；`sync_archive_file` 有 `content_text` 与 `task_id`（= `task.json.id`）。
- 结论：归档任务没有可写的 `task.json`，`ctx.tasks.list/get` 也读不到；只能 DB 关联。

## 9. 身份字段现状

- `task_external_ref.task_uid` 当前由 `apply.js:195` 传入 `complete.taskId`，即 `task.json.id`（slug）。
- `task.json.uid` 是独立 uuidv7（`.trellis/scripts/common/task_store.py:631`），DB 未使用。
- `plugins/witops-core/server/services/dispatch.js:756` 传 `taskUid: taskKey`，与派生层不一致。
- `task_external_ref.archived` 列存在（`packages/server/database-sql/v21.js:16`），但 claim/derive 从未置 1。
- 结论：手动关联前必须统一 `task_uid`，否则文件一同步就冲突；归档标记要在 claim 时写入。

## 10. 可用的任务索引

- `sync_task_index`（`packages/server/database-sql/v11.js:173`）有 `task_key`、`execution_task_key`、
  `relative_dir`、`title`、`archived`、`derived_stage`、`assignee_dev_id`、`last_activity_at`、`search_text`。
- `packages/server/team/task-index/query.js:17 queryTasks()` 已支持 `archived` 过滤；
  `stableTaskIdSql` 取 `execution_task_key` 的末段（`query-helpers.js:133`）。
- 索引不存 `uid`，但 `sync_archive_file.content_text` / `sync_task_space_file.content_text` 有
  `task.json` 原文，可在宿主 `task/search` 里解析 `uid`。
- 结论：新增 `ctx.tasks.search` 是支持归档任务选择器的最小宿主改动，不需要改索引表结构。
