# PRD：witops-core 手动关联 Trellis 任务（DB 为准）

- 任务目录：`.trellis/tasks/12-03-witops-manual-link`
- 创建人：kanyifei ／ 状态：planning（等 PRD 评审）
- 工作类型：fullstack ／ 复杂度：complex ／ 优先级：P1

## 1. 背景与问题

### 1.1 现有写路径

- 面板下发/同步：`plugins/witops-core/server/services/dispatch.js:712 createTaskRecord()` 建任务后
  调 `provider.claim()`，再写 `task.json.meta.witops` 与 `meta.external`。
- Agent 创建 API：`plugins/witops-core/server/services/create-workitems.js:1042 linkOperation()`
  只写 `meta.witops`，不调 `provider.claim()`。

### 1.2 关联的权威层其实是数据库，不是 task.json

- `task_external_ref` 对 `(namespace, ref)` 做 live 唯一约束，冲突返回 409
  （`packages/server/team/external-refs/service.js:181 claimExternalRef`）。
- 但 DB 的自动写入是派生的：`deriveTaskExternalRefs()` 只在 Agent 上传快照时由
  `packages/server/team/snapshot/apply.js:199` 调用，输入是 `task.json.meta.external`。
- 面板默认 `linksSource=file`，只读 `task.json.meta.witops`。

上一版设计沿用「文件为主、DB 为辅」。这对活跃任务自洽，但对归档任务不成立。

### 1.3 归档任务没有可写的 task.json

- Agent 批次里只要包含归档路径，`rejectArchiveGroups()` 直接 409
  `ARCHIVE_SYNC_SERVER_MANAGED`（`packages/server/team/snapshot/shared.js:24`）。
- 桌面端归档后本地活跃副本会被清理；`packages/desktop/src-tauri/src/agent/task_sync/upload.rs:207`
  的注释是「本地活跃副本已不存在（归档移出后的常态）」。
- 服务端归档来自 `trellis-archive` 分支，进入 `sync_archive_file`，不进入工作区；
  `ctx.tasks.list/get` 是文件实现，看不到归档任务。

因此归档任务只能走 DB 关联，不能要求先写 `task.json`。

### 1.4 身份不一致是既有 bug

- 派生层把 `task.json.id`（slug）写进 `task_external_ref.task_uid`
  （`packages/server/team/snapshot/apply.js:195` + `packages/server/team/snapshot/shared.js:94`）。
- `plugins/witops-core/server/services/dispatch.js:756` 却传 `taskUid: taskKey`。
- 两边不一致，文件一同步就会把同一条关联判成冲突。手动关联必须先把身份统一，否则会复制
  同一个 bug。

## 2. 目标

1. 在 witops-core 面板里，把任意一个已存在的 WitOps 工作项（工单 0 / 缺陷 2 / 需求 3 / 任务 4）
   手动关联到一个已存在的 Trellis 任务，**包括已归档任务**。
2. 关联的权威事实写 DB：`ctx.external.claim` 成功即关联成功。
3. 活跃任务在 DB 关联成功后再 best-effort 镜像到 `task.json`；镜像失败不回滚关联，标记
   `syncStatus: "db-only"`。
4. 归档任务只写 DB，不碰 `task.json`；解除时只 `ctx.external.unbind`。
5. 面板读取改为文件 + DB 合并（默认 `linksSource=shadow`），手动关联后立即可见。
6. 统一 `taskUid`：claim 与 derive 都用 `task.json.uid || task.json.id`，并修掉
   `dispatch.js:756` 的 `taskKey` 误用。
7. 占用冲突严格拒绝，告诉用户占用方，不做静默覆盖。

## 3. 非目标

- 不在 Board 的 Trellis 任务详情页增加反向入口（本期只做 WitOps 面板）。
- 不支持批量关联、按标题自动匹配、改绑（一次操作同时解绑+绑定）。
- 不双向同步状态/负责人/时间等字段；关联只建立身份映射。
- 不改 `witops-workbench` 的自动匹配逻辑。
- 不直接写 Board SQLite；DB 写入只通过宿主 `ctx.external.*`。
- 不做一次性 `task_uid` 数据迁移；旧 slug 行在下次 derive/claim 时按 `taskKey` 惰性改写到 uid。

## 4. 用户故事

- 作为开发者，我在面板看到一条 WitOps 任务没有 Trellis 关联，但本地已经有对应任务目录，
  我希望能直接选中它并建立关联，而不是重新创建一个重复任务。
- 作为开发者，我想把一条已归档的 Trellis 任务关联到 WitOps 工作项，用于追溯历史实现。
- 作为开发者，我关联错了任务，希望能在详情弹窗里解除关联后重新关联。
- 作为团队使用者，我希望关联冲突时看到「已被哪个任务占用」，而不是得到一条模糊的失败信息。

## 5. 功能需求

### R1 关联入口

- 工作项详情弹窗提供「关联 Trellis 任务」按钮；已关联时展示关联任务（目录、标题、状态、归档标记）
  和「解除关联」按钮。
- 主列表未关联的行在操作列提供「关联」按钮。
- 入口对 `type ∈ {0,2,3,4}` 全部可用。

### R2 任务选择

- 弹窗内可选择仓库（默认当前面板仓库），并可按标题、任务目录、`taskKey` 搜索。
- 同一任务只显示一个徽标：文件行与 DB 行按 `taskUid` 合并，不因 `taskKey` 前缀不同重复。
- 列表展示 `taskKey`（或目录）、标题、状态、负责人、归档标记、是否已关联其他 WitOps 工作项。
- 默认包含归档任务，可取消勾选只看活跃任务。
- 已关联到**其他**工作项的任务不可选，并显示占用方编号。
- 任务来源优先走宿主索引查询（活跃 + 归档）；索引不可用时回退 `ctx.tasks.list`。

### R3 建立关联

- 服务端以平台详情为准（不信任前端传入的标题/编号）。
- 先 `ctx.external.claim` 写 DB：
  - `namespace = witops@prod`
  - `ref = requirement:<id>`（type=3）或 `workitem:<id>`
  - `taskUid = task.json.uid || task.json.id`
  - `taskKey = <repositoryId>::<relativeDir>`
  - `archived = true|false`
  - `payload` 带 `title/status/assignee/archived/code/type/storyId/storyCode/storyName/dueDate/url`
- claim 成功后：
  - 活跃任务：best-effort 写 `task.json.meta.witops` + `meta.external`（保留其他 namespace）。
  - 归档任务：跳过文件写入。
- 响应带 `syncStatus: "mirrored" | "db-only"`；`db-only` 时带 `mirrorError`。
- 重复关联同一对（幂等）返回成功，不产生重复外部引用。

### R4 冲突与错误

以下情况必须拒绝写入，并返回可读原因：

| 场景 | 期望 |
| --- | --- |
| 目标任务已关联其他 WitOps 工作项（DB 或文件） | 409，提示已占用的编号/标题 |
| 当前工作项已关联其他 Trellis 任务（DB 或文件） | 409，提示现有 `taskKey` |
| 外部引用已被其他任务认领，且不是同一 `taskKey` 的旧行 | 409，提示 holder 的 `taskKey` |
| Trellis 任务不存在（活跃文件与索引都查不到） | 404 |
| WitOps 工作项不存在 / 会话失效 | 404 / 401 |
| 参数非法（type、id、taskKey） | 400 |

### R5 解除关联

- 仅允许解除「当前工作项 ↔ 当前任务」这一对；不匹配返回 409。
- 活跃任务：
  1. 先写 `task.json`：删除 `meta.witops`，并从 `meta.external` 移除 `witops@prod` 条目
     （保留其他 namespace）。
  2. 再 `ctx.external.unbind`。
  - 文件写失败：中止，不 unbind，仍保持关联。
  - unbind 失败：返回 `externalUnbound: false`，关联仍可见，可重试；重试只走 unbind。
- 归档任务：只 `ctx.external.unbind`，不碰文件。
- 已解除时幂等返回成功。
- 解除后列表与详情立即回到未关联状态。

### R6 身份统一

- `task_uid` 统一为 `task.json.uid || task.json.id`。
- 宿主任务 DTO 暴露 `uid`；`dispatch.js:756` 改为传 `uid || id`，不再传 `taskKey`。
- `apply.js` 的 `taskUid` 改为 `uid || id`；文件删除时按 `taskKey` 撤销外部引用。
- 旧行（`task_uid` 为 slug）在下次 derive/claim 时，如果 `task_key` 与当前任务一致，自动改写
  为 uid，不判冲突。

### R7 宿主能力

- `updateMeta` 支持 `meta.witops: null` 删除，保持对象路径的冲突保护。
- 新增 `ctx.tasks.search`：从团队任务索引（活跃 + 归档）返回
  `taskUid/taskKey/title/status/assignee/archived`。
- `external.claim` 支持 `archived` 参数，写入 `task_external_ref.archived`。
- 插件默认 `linksSource` 改为 `shadow`（文件 + DB 合并）。

### R8 权限与边界

- 只通过 `ctx.tasks.*`、`ctx.external.*` 读写，不直接接触 SQLite 或 `task.py`。
- 文件只写白名单仓库内 `.trellis/tasks/<dir>/task.json`，且只对活跃任务写。
- 不新增插件权限；沿用 `tasks:read`、`tasks:read:all`、`tasks:write`、`external:read/write`。
- 自动创建链路的「认领失败不阻断建任务」降级不变；手动关联因为用户显式发起，冲突时直接报错。

## 6. 约束

- 任务选择器单次最多 200 条（宿主索引查询上限 500，插件截断 200），返回 `truncated`。
- `taskKey` 固定为 `<repositoryId>::<relativeDir>`。
- 面板是经典脚本 + `TrellisBridge`，不引入构建步骤或第三方依赖。
- 面板 iframe 内不跳转 WitOps/外部页面，保持现有只读详情约定。
- 归档任务只在 team 模式（当前唯一运行模式）下可见；standalone 已废弃，不作为验收对象。

## 7. 验收标准

- [ ] `GET /api/plugins/witops-core/trellis-tasks?repositoryId=...&includeArchived=1` 返回活跃与
      归档任务，带 `taskUid`、`archived`、`witops` 占用信息；搜索生效。
- [ ] `POST /api/plugins/witops-core/link` 关联活跃任务后，DB 有 live 行，`task.json.meta.witops`
      与 `meta.external` 同步写入；面板 Trellis 列出现该任务。
- [ ] 关联归档任务后，DB 有 live 行且 `archived=1`，`task.json` 不存在或未被修改；面板在
      `linksSource=shadow` 下显示该关联。
- [ ] 需求（type=3）关联后 `businessId === storyId`，且需求行通过 `storyId` 展示该任务。
- [ ] 重复调用同一对关联返回 200，DB 与 `task.json` 均无重复。
- [ ] 目标任务已关联其他工作项时返回 409，且 DB 与 `task.json` 均不变。
- [ ] 外部引用被其他任务持有时返回 409，且 DB 与 `task.json` 均不变。
- [ ] 模拟 `updateMeta` 失败时，关联仍成功，响应 `syncStatus="db-only"`，DB 行保留。
- [ ] `DELETE /api/plugins/witops-core/link` 后 DB 行 revoked；活跃任务 `meta.witops` 被删除、
      `meta.external` 不再含 `witops@prod`；归档任务不触碰文件。
- [ ] 解除时 unbind 失败返回 `externalUnbound: false`，重试可成功。
- [ ] `dispatch.js` 创建的关联在文件同步后不产生冲突（`task_uid` 一致）。
- [ ] 详情弹窗展示关联任务（含归档标记）并可解除；列表未关联行有「关联」按钮。
- [ ] `yarn test --scope=plugins --file witops-core` 通过；
      `yarn test --scope=server --file plugin-boundary` 通过；
      `yarn test --scope=server --file plugin-external-refs` 通过。

## 8. 已确认的决策与待确认项

已确认：

- 入口范围：WitOps 面板（详情弹窗 + 列表行操作）。
- v1 支持解除关联，接受扩展宿主能力。
- 冲突策略：严格 1:1，拒绝并提示先解除；不做强制改绑。
- 归档任务纳入 v1，新增宿主索引查询能力。
- `taskUid` 统一为 `uid || id`，本任务一并修。

待评审确认：

- `linksSource` 默认从 `file` 改为 `shadow` 是否可接受（现有显式配置 `file` 的实例需要手动改，
  否则手动关联不可见）。
- `task/search` 作为新的宿主 RPC（`tasks:read` 权限）是否可接受；它只读团队任务索引，
  不暴露文件内容。
