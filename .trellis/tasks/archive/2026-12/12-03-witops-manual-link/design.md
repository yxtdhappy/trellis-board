# 设计：witops-core 手动关联 Trellis 任务（DB 为准）

## 1. 边界与存储模型

三层职责，不再把 `task.json` 当唯一真源：

| 层 | 作用 | 写入方 |
| --- | --- | --- |
| DB `task_external_ref` | 关联的权威事实、唯一性、冲突仲裁、跨端共享 | `ctx.external.claim/unbind` |
| `task.json.meta.witops` | 活跃任务的自描述镜像、离线/文件模式兜底 | 插件 best-effort 写 |
| `task.json.meta.external` | Agent 上传后派生 DB 的输入 | 插件 best-effort 写 |

- 手动关联：**先 DB，后文件**。DB claim 成功即关联成功；文件镜像失败不回滚。
- 归档任务：只写 DB，不写文件。
- 读取：`linksSource` 默认 `shadow`，文件事实优先、DB 补状态与文件缺失行。
- 插件不直接接触 SQLite；DB 写入只走 `ctx.external.*`。

## 2. 身份契约

### 2.1 `taskUid`

统一为 `task.json.uid || task.json.id`：

```js
const taskUid = String(task.uid || task.id || '').trim()
```

- `task.json.id` 是目录 slug，归档索引 `execution_task_key` 末尾也是它。
- `task.json.uid` 是 uuidv7；新任务都有，旧任务可能没有，回退 `id`。
- 宿主任务 DTO 增加 `taskId`（`task.id`）与 `uid`（`task.uid`），插件不自行读文件。

### 2.2 旧数据惰性迁移

- 旧 `task_external_ref.task_uid` 可能是 slug。下次 `derive` / `claim` 时，如果
  `row.task_key === 当前 taskKey` 且 `row.task_uid !== uid`，直接把 `task_uid` 改写成 uid，
  不判冲突。
- 不做一次性迁移；`task_key` 为空的旧行仍按冲突处理。

### 2.3 删除任务时的撤销

`task_external_ref` 同时有 `task_uid` 与 `task_key`。文件删除时可能拿不到 uid，
`revokeTaskExternalRefs` 增加 `taskKey` 条件：

```sql
WHERE (task_uid = ? OR task_key = ?) AND state IN ('reserved', 'active')
```

## 3. DB 契约

### 3.1 `claim` 增加 `archived`

`packages/server/team/external-refs/service.js:181 claimExternalRef` 增加参数
`archived = false`，写入/更新 `task_external_ref.archived`：

```js
const archivedFlag = archived ? 1 : 0
// INSERT ... archived ...
// UPDATE task_external_ref SET ..., archived = ?, updated_at = ? WHERE id = ?
```

`linkFromRow` 已经返回 `archived: Boolean(row.archived)`，无需改。

### 3.2 `claim` 旧行改写

在 `existing && existing.task_uid !== uid` 分支：

```js
const sameTask = taskKey && existing.task_key && existing.task_key === taskKey
if (!sameTask) throw conflictError(existing)
db.prepare(`UPDATE task_external_ref SET task_uid = ?, updated_at = ? WHERE id = ?`)
  .run(uid, at, existing.id)
existing.task_uid = uid
```

### 3.3 派生层旧行改写

`packages/server/team/external-refs/derive.js` 在 `live && live.task_uid !== uid` 分支：

```js
if (live.task_key && live.task_key === taskKey) {
  statements.updateExternalRefTaskUid.run(uid, live.id)
  live.task_uid = uid
} else {
  // 原冲突逻辑
}
```

新增 prepared statement：

```js
updateExternalRefTaskUid: db.prepare(
  `UPDATE task_external_ref SET task_uid = ?, updated_at = ? WHERE id = ?`,
),
```

### 3.4 `archived` 的派生

- 活跃文件派生：`archived: task.archived === true ? 1 : 0`（通常 0）。
- 归档导入目前不调用 derive；手动关联归档任务时由 `claim` 直接写 `archived=1`。
- 已关联任务后续被归档时，DB 的 `archived` 可能滞后；面板以任务索引的 `archived` 覆盖显示，
  DB 行在下一次 claim/derive 时刷新。

## 4. 宿主变更

### 4.1 `updateMeta` 支持删除 `meta.witops`

文件：`packages/server/plugins/task-service.js:247 updateMeta()`。

```js
if (patch.witops === null) {
  delete nextMeta.witops
} else if (patch.witops !== undefined) {
  // 现有对象校验 + 身份字段冲突保护
  nextMeta.witops = { ...previousWitops, ...patch.witops }
}
```

- 只放开「显式 null = 删除」，其余合并语义不变。
- 同步更新 `.trellis/spec/backend/plugin-runtime.md` §5 / §8。

### 4.2 任务 DTO 暴露身份

`packages/server/plugins/task-service.js:102 toTaskDto()` 增加：

```js
taskId: task?.id ?? null,
uid: task?.uid ?? null,
```

### 4.3 新增 `ctx.tasks.search`

目的：让插件能查到**归档任务**，并拿到 `taskUid`。文件型 `list/get` 看不到归档任务。

#### SDK

`packages/server/plugins/sdk.js` 的 `tasks` 增加：

```js
search: (params = {}) => call('task/search', params),
```

#### Supervisor

- `packages/server/plugins/protocol.js` `PERMISSION_BY_METHOD` 增加
  `'task/search': 'tasks:read'`。
- `packages/server/plugins/supervisor.js` `task/search` 分支：
  - `scope === 'all'` 时额外要求 `tasks:read:all`（与 `task/list` 一致）。
  - 调用 `this.tasks.search(params)`。

#### `task-service.search`

`packages/server/plugins/task-service.js` 增加：

```js
function search({ repositoryId, query = '', includeArchived = false, limit = 200 } = {}) {
  const project = findRepository(repositoryId)
  const max = Math.min(Math.max(Number(limit) || 200, 1), 500)
  const rows = db.prepare(`
    SELECT task_space_id, project_id, task_key, execution_task_key, relative_dir,
           title, archived, derived_stage, assignee_dev_id, last_activity_at
    FROM sync_task_index
    WHERE project_id = ?
      AND (? = 1 OR archived = 0)
      AND (title LIKE ? OR task_key LIKE ? OR search_text LIKE ?)
    ORDER BY last_activity_at DESC
    LIMIT ?
  `).all(project.id, includeArchived ? 1 : 0, like, like, like, max)
  // 同一 task_key 可能出现在多个 task space，按 last_activity_at 去重
  // archived 行从 sync_archive_file 读 task.json 内容解析 uid；
  // 活跃行从 sync_task_space_file 读；都取不到时回退 execution_task_key 末段。
}
```

返回：

```json
{
  "items": [
    {
      "taskUid": "0193...",
      "taskKey": "repo::12-03-foo",
      "projectId": "repo",
      "relativeDir": "12-03-foo",
      "title": "T10001 【任务】列表页重构",
      "status": "in_progress",
      "assignee": "bob",
      "archived": true
    }
  ],
  "total": 1,
  "truncated": false
}
```

- 索引没有行（standalone / 本地未建索引）时回退 `list({ repositoryId, includeArchived })`，
  用 DTO 的 `uid/taskId` 补 `taskUid`。
- 只读，不写索引。

### 4.4 `dispatch.js` 使用 uid

`plugins/witops-core/server/services/dispatch.js:756`：

```js
taskUid: created?.uid || created?.taskId || taskKey,
```

`ctx.tasks.create` 返回的 DTO 已含 `uid/taskId`（4.2）。

### 4.5 `apply.js` 使用 uid、删除按 taskKey 撤销

`packages/server/team/snapshot/apply.js:195`：

```js
const taskUid = taskUidFromJson(file.content) || before?.task_id || null
if (file.deleted) {
  revokeTaskExternalRefs(db, {
    taskUid,
    taskKey: `${space.project_id}::${file.taskDir}`,
    timestamp,
  })
} else {
  deriveTaskExternalRefs(db, { taskUid, projectId: space.project_id, taskSpaceId, taskKey, contentText: file.content, timestamp })
}
```

`packages/server/team/snapshot/shared.js` 增加：

```js
export function taskUidFromJson(content) {
  const value = parseJson(content, null)
  const uid = typeof value?.uid === 'string' ? value.uid.trim() : ''
  return uid || taskIdFromJson(content)
}
```

### 4.6 `linksSource` 默认改为 `shadow`

- `plugins/witops-core/server/services/core.js` `DEFAULTS` 增加 `linksSource: 'shadow'`。
- `plugins/witops-core/server/services/links.js` 的默认值改为 `'shadow'`。
- README 更新：`file` 只读文件，手动关联不可见；`shadow` 文件优先 + DB 补缺；`server` 只读 DB。
- 已有实例若显式配置 `linksSource: "file"`，需要改为 `shadow` 才能看到手动关联。

## 5. 插件服务 `manual-link.js`

新增 `plugins/witops-core/server/services/manual-link.js`：

```js
export function createManualLink({
  ctx, config, links, provider, session, client, fetchItem, logger
})
```

### 5.1 `listTasks({ repositoryId, query, includeArchived, limit })`

1. `repositoryId` 为空回退 `config.repositoryId`；仍为空 → 400。
2. 优先 `ctx.tasks.search({ repositoryId, query, includeArchived, limit })`。
3. 索引不可用或为空 → `ctx.tasks.list({ repositoryId, includeArchived })`，本地过滤。
4. 用 `provider.list({})` 建 `taskUid -> 占用` 映射（无 uid 时回退 `taskKey`）；每条任务附 `witops`。
   `ctx.tasks.list` 的 `taskKey` 前缀是仓库 id，`ctx.tasks.search` 是索引里的项目名，
   两者可能不同，占用判断与去重都以 `taskUid` 为准。
5. 截断到 `limit`（默认 200，最大 500），返回 `truncated`。

### 5.2 `resolveTask({ repositoryId, taskKey })`

```js
try {
  const task = await ctx.tasks.get({ taskKey })
  return {
    taskKey,
    taskUid: task.uid || task.taskId || null,
    title: task.title,
    status: task.status,
    assignee: task.assignee,
    archived: Boolean(task.archived),
    meta: task.meta ?? {},
    source: 'file',
  }
} catch (error) {
  if (!isNotFound(error)) throw error
  // 索引里的 taskKey 前缀可能是项目名；宿主 findRepository 同时接受仓库 id 与名称。
  const page = await ctx.tasks.search({ repositoryId, query: taskKey, includeArchived: true, limit: 50 })
  const hit = page.items.find((item) => item.taskKey === taskKey)
  if (!hit) throw new ManualLinkError(404, 'TRELLIS_TASK_NOT_FOUND', 'Trellis 任务不存在')
  return { ...hit, meta: null, source: 'index' }
}
```

### 5.3 `link({ type, id, taskKey })`

```
validate(type, id, taskKey)
item = await fetchItem(type, id)                  // 平台权威字段
task = await resolveTask({ repositoryId, taskKey })

// 1) 工作项是否已关联其他任务（DB 优先，文件兜底）
holder = await provider.find({ type, businessId: id })
if (holder?.taskKey && holder.taskKey !== taskKey) -> 409 WITOPS_ITEM_LINKED
if (task.source === 'file' && task.meta?.witops?.businessId
    && String(task.meta.witops.businessId) !== String(id)) -> 409 TRELLIS_TASK_OCCUPIED

// 2) 目标任务是否已被其他工作项占用（DB）
const ref = refOf({ type, businessId: id })
const all = await provider.list({})
const occupied = (all.items ?? []).find((row) => row.taskKey === taskKey && row.ref !== ref)
if (occupied) -> 409 TRELLIS_TASK_OCCUPIED

// 3) 先写 DB
claimed = await provider.claim({
  projectId: repositoryId,
  taskUid: task.taskUid,
  taskKey,
  type,
  businessId: id,
  archived: task.archived,
  payload: { title: task.title, status: task.status, assignee: task.assignee,
             archived: task.archived, code: item.code, type, storyId: item.storyId,
             storyCode: item.storyCode, storyName: item.storyName,
             dueDate: item.dueDate, url: item.url },
})

// 4) 活跃任务 best-effort 镜像；归档任务跳过
let syncStatus = 'db-only'
let mirrorError = null
if (!task.archived && task.source === 'file') {
  try {
    await mirrorToFile({ task, item, ref, claimed })
    syncStatus = 'mirrored'
  } catch (error) {
    mirrorError = error.message
    logger.warn('手动关联已写 DB，但 task.json 镜像失败', { taskKey, error: error.message })
  }
}

links.invalidate(); clearReadCache()
return { ok: true, link: await describeLink({ type, id, taskKey }), syncStatus, mirrorError }
```

`mirrorToFile`：

```js
const witops = { ...itemFields, source: 'manual', syncStatus: 'linked', linkedAt: now }
const external = (task.meta?.external ?? []).filter((e) => e.namespace !== namespace)
external.push({ namespace, ref, payload })
await ctx.tasks.updateMeta({ repositoryId, taskKey, meta: { witops, external } })
```

- 同 `businessId` 的幂等路径只补非身份字段，避免撞宿主身份冲突保护。
- `meta.external` 是整数组替换，必须保留其他 namespace。

### 5.4 `unlink({ type, id, taskKey })`

```
task = await resolveTask({ repositoryId, taskKey })
ref = refOf({ type, businessId: id })
row = (await provider.find({ type, businessId: id }))?.link ?? null
if (row?.taskKey && row.taskKey !== taskKey) -> 409 LINK_MISMATCH

if (task.source === 'file') {
  const current = task.meta?.witops?.businessId
  if (current != null && String(current) !== String(id)) -> 409 LINK_MISMATCH
  if (current != null || task.meta?.external?.some(e => e.namespace === namespace)) {
    const external = (task.meta?.external ?? []).filter(e => e.namespace !== namespace)
    await ctx.tasks.updateMeta({ repositoryId, taskKey, meta: { witops: null, external } })
  }
}

if (row?.id) {
  try { await provider.unbind(row.id) }
  catch (error) {
    // 文件已清理；DB 行仍在，可重试
    return { ok: true, externalUnbound: false, error: error.message }
  }
}
links.invalidate(); clearReadCache()
return { ok: true, externalUnbound: true }
```

顺序理由：

- 活跃任务先清文件再 unbind：文件写失败时不动 DB，仍保持关联。
- 文件写成功后 unbind 失败：文件已无 witops 条目，DB 行保留；重试 `unlink` 会只走 unbind。
- 归档任务没有文件，直接 unbind。
- 已解除（无 DB 行、无文件 meta）幂等返回成功。

### 5.5 错误码

| code | status | 触发 |
| --- | --- | --- |
| `INVALID_TYPE` / `INVALID_ID` / `INVALID_TASK_KEY` | 400 | 参数非法 |
| `WITOPS_ITEM_NOT_FOUND` | 404 | 平台详情取不到 |
| `TRELLIS_TASK_NOT_FOUND` | 404 | 文件与索引都查不到 |
| `TRELLIS_TASK_OCCUPIED` | 409 | 目标任务已有其他 `witops` |
| `WITOPS_ITEM_LINKED` | 409 | 工作项已关联其他任务 |
| `EXTERNAL_REF_CONFLICT` | 409 | 外部引用被其他任务持有 |
| `LINK_MISMATCH` | 409 | 解除时工作项与任务不匹配 |

## 6. 路由

在 `plugins/witops-core/server/routes/index.js` 注册：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/trellis-tasks` | 任务选择器数据源（含归档） |
| `POST` | `/link` | 建立关联 |
| `DELETE` | `/link` | 解除关联 |
| `GET` | `/item-detail` | 响应新增 `trellisTasks` |

`GET /trellis-tasks` 响应：

```json
{
  "repositoryId": "repo",
  "items": [
    {
      "taskUid": "0193...",
      "taskKey": "repo::12-03-foo",
      "relativeDir": "12-03-foo",
      "title": "T10001 【任务】列表页重构",
      "status": "in_progress",
      "assignee": "bob",
      "archived": true,
      "witops": { "type": 4, "businessId": "10001", "code": "T10001" }
    }
  ],
  "total": 1,
  "truncated": false
}
```

`POST /link` 响应：

```json
{
  "ok": true,
  "link": { "taskKey": "repo::12-03-foo", "title": "...", "status": "in_progress", "archived": true },
  "syncStatus": "db-only",
  "mirrorError": null
}
```

`DELETE /link` 响应：`{ "ok": true, "externalUnbound": true }`。

`/item-detail` 的 `trellisTasks` 复用 `links.forItem(item)`；`linksSource=shadow` 时包含
只有 DB 行的归档关联。

## 7. 面板

### 7.1 新增 `panel/dialogs/link.js`

- `global.WitopsLinkDialog.create({ bridge, onLinked })`，`open({ type, id, code, title })`。
- 结构：项目下拉、搜索框、「包含归档任务」复选框（默认勾选）、任务列表、错误区。
- 打开时请求 `/trellis-tasks`；搜索/项目/归档开关都重新请求。
- 渲染：单选项 + 标题 + 目录 + 状态/负责人 + 归档徽标；被其他工作项占用的项 `disabled`，
  提示「已关联 <code>」。
- 确认：禁用 ok → `bridge.post('/link', { type, id, taskKey })` → 成功关闭并 `onLinked()`；
  失败在错误区展示 `error.message`，保留弹窗。
- `db-only` 时提示「已关联，但 task.json 镜像失败，下次同步会补齐」。

### 7.2 详情弹窗 `panel/views/detail.js`

- 新增「Trellis 关联」区块：目录/状态/归档标记 + 「解除关联」。
- `#detail-link` 按钮：未关联显示「关联 Trellis 任务」；已关联也可再次打开（先解除再改绑）。
- 解除：`confirm()` → `bridge.delete('/link', body)` → `open(current, { force: true })`。
- `externalUnbound: false` 时提示「平台解绑未完成，请重试」。

### 7.3 列表 `panel/views/board.js`

- 未关联行操作列增加「关联」按钮。
- 关联成功后 `void load(true)` 刷新 Trellis 列。

### 7.4 脚本顺序

`panel/index.html` 在 `views/detail.js` 之后、`core/state.js` 之前引入 `dialogs/link.js`，
由 `state.js` 创建实例。新增面板文件必须同时登记到
`plugins/witops-core/server/routes/panel.js` 的 `panelAssets` 白名单，否则宿主返回 404，
`WitopsLinkDialog` 不会挂到 `window`，点击「关联」无反应。

## 8. 缓存与一致性

- `links.invalidate()` + `clearReadCache()`：关联/解除后立即失效。
- 面板详情缓存 30s，操作后 `force: true` 重新拉取。
- `shadow` 模式下 DB 行只补文件缺失的行，不覆盖文件事实；`server` 模式只读 DB。
- 文件行与 DB 行可能因 `taskKey` 前缀不同而重复，`links` 按 `taskUid` 合并，保留文件标题、
  补上 DB 的 `state/linkId/archived`。
- `provider.list({})` 失败时 `loadServerLinks` 返回空索引，面板退化为文件模式，不报错。

## 9. 测试策略

| 层 | 文件 | 覆盖 |
| --- | --- | --- |
| 宿主 | `packages/server/test/plugin-boundary.test.js` | `meta.witops: null` 删除；对象路径冲突保护不回退 |
| 宿主 | `packages/server/test/plugin-task-search.test.js`（新增） | 索引查询、归档行、uid 解析、索引为空回退 |
| 宿主 | `packages/server/test/plugin-external-refs.test.js` | `archived` 写入；旧 slug 行按 taskKey 改写；删除按 taskKey 撤销 |
| 插件 | `plugins/witops-core/test/manual-link.test.js` | 活跃/归档关联、db-only、冲突矩阵、幂等、解除 |
| 宿主 | `packages/server/test/plugin-task-key.test.js`（新增） | 仓库 id/名称反查 `taskKey` |
| 插件 | `plugins/witops-core/test/manual-link-unit.test.js`（新增） | 镜像失败、归档跳过、同 uid 不同 key、占用按 uid |
| 插件 | `plugins/witops-core/test/links.test.js`（新增） | 文件/DB 同 uid 合并、归档仅 DB |
| 面板 | `plugins/witops-core/test/panel-link.test.js` | 列表渲染、占用禁用、归档徽标、成功/失败路径 |
| 面板 | `plugins/witops-core/test/index.test.js` | `panel/dialogs/link.js` 资源白名单 |

命令：

```bash
yarn test --scope=plugins --file witops-core
yarn test --scope=server --file plugin-boundary
yarn test --scope=server --file plugin-external-refs
```

## 10. 风险与回滚

| 风险 | 缓解 |
| --- | --- |
| `linksSource=shadow` 改变默认读取行为 | 文件事实优先，DB 只补缺失；保留 `file/server` 配置；README 说明 |
| `task/search` 索引滞后 | 回退 `ctx.tasks.list`；面板显示 `truncated`；不写索引 |
| uid 旧行改写误判 | 只在 `task_key` 完全一致时改写；`task_key` 为空仍冲突 |
| `archived` 标记滞后 | 关联时以索引为准；面板用索引覆盖显示；后续 claim/derive 刷新 |
| `meta.external` 整数组替换误删其他 namespace | 写入前按 namespace 过滤；单测覆盖 |
| 文件镜像失败导致 DB 与文件不一致 | 不回滚，标记 `db-only`；下次 Agent 同步 derive 补齐 |
| unbind 失败后 DB 行残留 | 返回 `externalUnbound:false`；重试只走 unbind；面板提示 |
| 归档任务被写入 task.json | `archived` 分支跳过 `updateMeta`；L3 断言无文件写入 |

回滚：

- 宿主 `updateMeta`、`task/search`、`claim archived`、uid 修正是独立增量，可分别回滚。
- 插件 `manual-link.js`、路由、面板按钮可整体删除；`linksSource` 默认改回 `file` 即恢复旧读取行为。
