# 扫描与持久化

## 共享 watcher

- `packages/shared/trellis-watcher.js` 是目录过滤、递归监听、事件字段和 close/rebuild 的唯一实现。
- 单机 `packages/server/watcher.js` 只做兼容包装；桌面 sidecar 直接使用共享模块。
- 团队任务监听只接受活动任务路径，`tasks/archive/**` 事件必须在进入 debounce、ownership 或上传前
  丢弃；团队服务端不得启动该 watcher 监听自己的项目工作副本。
- 事件保留兼容字段 `relativePath`（相对 `.trellis`）和 `trellisPath`（相对仓库，含 `.trellis/`）。
- 实现基于 `chokidar`（`ignoreInitial: true`、`depth: 20`）：`rebuild()`/`close()` 返回 Promise，`ready()` 在所有 watcher 首次扫描后 resolve；`status().enabled` 在 ready 之前恒为 `false`，启动流程必须 `await ready()` 再读取。

## 扫描输入

任务扫描根统一为 `.trellis/tasks`。只有包含 `task.json` 的任务目录成为任务；
`archive/` 下任意嵌套层级的任务仍会被发现并标记为归档。Team 的活动任务扫描根只包含
`.trellis/tasks/<task-dir>`，`archive/` 在客户端和 Agent 快照进入索引前即被排除；Team 归档来自
服务端后台 Git 导入的 `sync_archive_file`，两条事实源在 taskSpace 索引中合并。

这里有两类扫描输入：

- Team taskSpace 的活动扫描只物化 `sync_task_space_file`；归档扫描只物化 `sync_archive_file`
  元数据并从 `archive-snapshots/` 读取本地正文。两条索引链路都不读取 Git、workspace、
  `.developer`、scripts、spec、config 或 workflow；只有归档同步阶段允许独占远端 Git。
- 归档 Git importer 导入 `.trellis/tasks/archive/**` 中的全部普通文件，包括
  `.png/.ps1/.xlsx/.class/.pen`。SQLite `content_text` 不再写新正文，完整文件进入内容寻址本地快照；
  legacy 行在成功同步前继续只读回退。

任务证据主要来自：

- `task.json`、`prd.md`、`design.md`、`implement.md`。
- `implementation-report.md`、`check-report.md`、`e2e-report.md`。
- 任务根目录中任意直接存在的其他 `.md` 文件；详情统一通过
  `artifacts.markdownFiles` 返回，不能只展示预定义文件名。
- 后端任务的 `api-e2e-report.md` 是 `e2e-report.md` 的 E2E 兼容来源；定义名优先，
  但两者都必须保留在根目录 Markdown 集合中。
- `research/` 目录。
- `implement.jsonl`、`check.jsonl` 条数。
- 开发者 workspace 的 `index.md` 和 `journal-*.md`。
- Git 分支元数据。

阶段判断读取原文件。详情展示时每个产物预览截断到 `40_000` 字符，但截断不能影响阶段推导。

## 阶段语义

13 个阶段顺序为：

```text
prd -> research -> design -> implementPlan -> context -> review
    -> implement -> check -> e2e -> spec -> commit -> archive -> journal
```

推导依据包括 PRD 的 Requirements/Acceptance Criteria 语义、报告内容、`task.status`、JSONL 记录、workspace journal、相关文件、提交和归档位置。进度只统计必需阶段；`e2e` 标记为可选，缺少它不阻塞后续收尾。

`task.status=in_progress` 只表示任务已开始，不能单独完成 `implement`。实施完成还必须存在实施报告、检查报告、已勾选验收项、提交或 `status=completed`；`implement.md` 中已勾选的检查项只有在已有上述实施完成证据时，才能进一步完成 `check`。归档任务仍按归档目录补齐历史阶段，不因这项证据门禁回退已完成阶段。

E2E 只接受明确的执行完成证据。`implement.md` 中的计划、条件句或“下一步做 E2E”不能计为完成；否定语句也不能计为完成。[packages/server/test/loader.test.js](../../../packages/server/test/loader.test.js) 对这些分支有回归。

人工阶段由 `setManualStage()` 写入 SQLite `task_stage` 表，键为 `${projectId}/${relativeDir}`。`withManualStages()` 只覆盖被勾选的阶段，不自动补齐前序阶段。写入人工阶段时还必须把 `executionTaskKey` 传入同一事务，追加 `stage_manual_confirmed` 事件。移除项目时必须在同一事务中清理该 `${projectId}/` 前缀下的人工阶段和 `${projectId}::` 前缀下的执行扩展数据，避免项目重新加入或任务路径复用时继承旧值。

## 列表与详情

`scanRepository()` 生成完整扫描结果。列表 API 使用 `toTaskListItem()` 白名单字段，避免把 `artifacts` 正文和额外详情带出；`scanTask()` 为详情返回最新单任务扫描结果。

`taskKey` 是 `${project.id}::${relativeDir}`，用于当前路径定位、缓存和前端选中态，归档后会变化。计划字段、标签和事件使用 `${project.id}::${task.id || dirName}` 形式的 `executionTaskKey`，归档不改变该身份。扫描汇总必须检查同一项目内执行身份是否重复；冲突任务仍返回列表，但 `executionIdentityValid=false`，不得投影共享扩展数据或接受扩展写入。

团队任务索引列表保留 `archivedAt`。归档查询按真实归档时间倒序并生成稳定游标；活动任务仍按最后活动时间倒序。归档响应额外返回当前筛选范围内出现过的负责人集合，供完整负责人筛选使用。

详情合并使用 `mergeTaskDetail()`：先合并磁盘详情与缓存列表/分组字段，再应用 SQLite 当前人工阶段。SQLite 人工阶段必须是最终值，缓存中的 `stages`、`manualStage` 和 `derivedStage` 不得反向覆盖。

### 任务根目录 Markdown 产物契约

#### 1. Scope / Trigger

- 修改任务根目录 Markdown 扫描、产物卡片、E2E 文件兼容或详情产物字段时适用。
- 该契约同时约束 `loader.js`、Team 物化扫描、扫描缓存和 Web 任务详情，属于跨层接口变化。

#### 2. Signatures

- 详情：`artifacts.markdownFiles: Array<{ path: string, content: string, truncated: boolean }>`。
- 固定产物：`artifacts.e2eReport` 优先指向精确的 `e2e-report.md`，不存在时才回退到
  `api-e2e-report.md`。
- 前端：`readArtifacts(task)` 先输出固定语义卡片，再追加未被认领的 `markdownFiles`。
- 缓存：`taskBaseSignature()` 必须包含根目录全部 `.md` 名称与 `statSignature()`。

#### 3. Contracts

- 只扫描任务根目录的直接普通 `.md` 文件，不递归 `research/`、`evidence/` 等子目录。
- `markdownFiles` 只在完整任务详情返回；`toTaskListItem()`、Worker 列表投影和
  `/api/board` 不得携带产物正文。
- 固定卡片顺序保持 PRD、Design、Implement、实施报告、检查报告、E2E 报告。
- 固定卡片路径已认领的文件不得再生成通用卡片；路径比较前统一反斜杠为 `/`。
- 通用卡片 label 使用去掉 `.md` 后缀的文件名，并按稳定顺序排列。
- `api-e2e-report.md` 可完成 E2E 阶段推导的条件与 `e2e-report.md` 相同，仍要求明确完成证据。
- 单个详情正文继续截断到 `40_000` 字符，截断不改变阶段推导。

#### 4. Validation & Error Matrix

| 条件 | 结果 |
| --- | --- |
| 根目录存在任意新增 `.md` | 详情出现一次通用卡片，缓存签名变化 |
| `.md` 仅在子目录 | 不进入 `markdownFiles` |
| 仅存在 `api-e2e-report.md` | 固定 E2E 卡片指向该文件，阶段可完成 |
| 两个 E2E 文件同时存在 | `e2eReport` 指向 `e2e-report.md`；API 报告仍作为通用卡片显示 |
| 固定文件与通用集合路径重合 | 只显示固定卡片一次 |
| Markdown 正文读取失败 | 不阻塞任务详情；该文件正文为空 |
| 任务目录在读取期间消失 | 沿用现有任务扫描失败关闭，不在本契约内吞掉目录级异常 |

#### 5. Good/Base/Bad Cases

- Good：根目录新增 `notes.md`，详情显示固定卡片后再显示 notes，路径无重复。
- Base：旧服务端没有 `markdownFiles`，新前端仍只显示固定卡片。
- Bad：前端继续只遍历硬编码 key，导致后端任务生成的 `api-e2e-report.md` 不可见。

#### 6. Tests Required

- `packages/server/test/loader.test.js`：根目录扫描、子目录排除、固定文件去重数据、
  API E2E 回退、双 E2E 并存、新增/修改/删除缓存失效。
- `packages/web/test/task-detail-artifacts.test.js`：固定卡片顺序、通用卡片追加、路径去重、
  Windows/Unix 分隔符规范化。
- 真实 Team 物化 + 浏览器：根目录报告可打开，`api-e2e-report.md` 正文和 E2E 阶段证据一致。

#### 7. Wrong vs Correct

Wrong：

```js
const e2eReportPath = path.join(taskDir, 'e2e-report.md')
const artifacts = { e2eReport: normalize(e2eReportPath) }
```

Correct：

```js
const rootMarkdown = readRootMarkdown(taskDir)
const e2eReport = rootMarkdown.get('e2e-report.md') || rootMarkdown.get('api-e2e-report.md')
const artifacts = {
  e2eReport,
  markdownFiles: [...rootMarkdown.values()],
}
```

## 缓存

`loader.js` 维护模块级 `taskScanCache` 和 `gitMetadataCache`：

- 任务缓存按文件 stat 签名判断是否复用。
- Git 元数据缓存 TTL 为 `60_000ms`。
- 消失的任务会从缓存中清理。
- Team snapshot Worker 使用唯一临时根物化，必须传 `disableTaskCache: true`；否则
  `taskScanCache` 会按临时路径累积旧条目。
- 单个任务变化可以走 `refreshCachedTask()`；workspace 或关系变化可能要求更宽范围重算。
- PRD 验收计数、Design 是否非骨架等轻量摘要必须随新证据进入任务缓存签名，并通过 `toTaskListItem()` 保留摘要对象、移除产物正文；不要在列表投影中再套一层不存在的 `summary.summary`。

HTTP 层把完整 board 持久化到 SQLite `scan_cache` 单行，并用 `SCAN_SCHEMA_VERSION` 校验，当前协议为 `11`。读取旧版本缓存时视为无效。SQLite `board_state` 保存刷新运行状态和 `executionWipLimit`；两者都不是业务事实来源。任务扫描事实来自仓库文件，人工阶段和执行扩展事实来自 `task_stage`、`task_execution`、`task_tag`、`saved_view`、`task_event`、`task_dependency`。

刷新完成后比较上一个有效 board 与新 board 的 `derivedStage`。首次追踪、扫描缓存升级失效或缺失时只写 `tracking_started` 基线；后续真实变化写 `stage_observed`。身份冲突或归档任务不作为阶段观察基线。人工阶段接口触发的刷新应抑制扫描观察，避免把人工写入重复记成扫描变化。

## SQLite 持久化

运行数据目录中的 `board.sqlite` 使用 Node 24 内置 `node:sqlite`，没有第三方驱动。主线程共享一个进程级连接，扫描 Worker 在自身线程内另开连接；`DatabaseSync` 不跨线程传递。

`database.js` 是 schema 和迁移的唯一所有者：

- 当前 schema 为 v16。新库和旧库升级都保留旧账号、团队、`team_project`、`project_live_*`、
  `git_operation`、`git_credential` 和插件表，并新增 `sync_project`、
  `sync_task_space`、`sync_task_space_file`、`sync_task_space_batch`、`sync_active_agent`、
  `sync_agent_binding`、`sync_agent_cursor`、`sync_task_index`、`sync_task_command`、
  `sync_task_merge_evidence`、`sync_conflict`、`sync_file_audit`、`sync_archive_snapshot`、
  `sync_archive_file`、
  `sync_archive_git_credential`、`sync_archive_sync_config/state/log`、`sync_task` 和
  `sync_task_lease` 等表。
- Team runtime 只读写 `sync_*`、账号、团队、审计和执行扩展表；旧 Git 和实时覆盖表只作为人工回滚材料，
  不在启动、扫描、项目接入或命令链路中读取。
- `sync_task_space_file` 保存 LF 规范化后的活动正文、摘要、删除墓碑、来源 Agent/用户和 revision；
  `sync_archive_snapshot` 保存归档来源 HEAD、active 标记、本地存储根和 manifest 摘要，
  `sync_task_space` 分别保存已激活和候选快照指针，`sync_archive_file` 只保存当前候选/active
  映射的 SHA-256、Git OID、大小、MIME、`storage_key` 和文本摘要投影，
  `sync_archive_file_history` 用不可变 fileId 保存被替换但仍可能被旧 Board 访问的映射。
  活动路径不得写入归档表，archive 路径不得写入 Agent 文件表；
  `sync_task_index` 以 `(task_space_id, task_key)` 隔离路径实例；跨 taskSpace 判定同一稳定任务时
  使用 `execution_task_key` 的 `::<task.json.id>` 后缀。默认查询在基线索引已有同一稳定任务 ID 时
  隐藏来源旧副本。
- `sync_agent_binding` 保存 `is_listening`、`listener_reported_at` 和 `last_listener_at`。
  `is_listening` 只是最近报告值，读取在线人数时必须叠加报告时间、设备心跳、active Agent 和
  project/taskSpace 状态。
- `sync_task_space` 保存 `retired_at`、`retired_by_user_id` 和 `retired_reason`。只有
  `retired_at IS NOT NULL` 是弃用；历史 `status=disabled` 不能被迁移或查询隐式转成 retired。
- `task_dependency` 保存稳定 `executionTaskKey` 双方、原因、创建人、创建时间和可空解除时间；活动边 `(blocker_task_key, blocked_task_key)` 唯一，双向查询有索引。解除只写 `resolved_at`，历史行不删除。
- 启用 WAL、外键、`busy_timeout=5000` 和 `synchronous=NORMAL`。
- v10 -> v11 迁移必须在 `BEGIN IMMEDIATE` 中通过 `PRAGMA table_info` 幂等补三列，再创建
  `sync_agent_binding_listener` 索引。v11 -> v12 幂等补 retired 三列和索引、`sync_project.baseline_branch`，
  创建 `sync_task_merge_evidence`、task ID 索引并回填基线；已有项目优先选择最早创建的活动
  taskSpace，时间相同按 ID 排序。v13 -> v14 创建归档表、凭据表、同步状态/日志表，增加活动/归档
  双 revision 和 `sync_task_space_scan_cache.projection_state_json`，并把旧 archive 文件复制为只读
  legacy 缓存后从 Agent 文件表移除。v14 -> v15 增加 `sync_archive_snapshot` 和
  `sync_archive_file_history`，`sync_archive_file` 幂等补
  `id/snapshot_id/size_bytes/mime_type/storage_key/text_excerpt`，快照表补 active 标记，
   taskSpace 补 active/candidate 快照指针，并回填 legacy ID、大小和现有 active 引用。
  `snapshot_id`、历史快照和 taskSpace 指针都有外键约束；每个 taskSpace 的 active 快照由
  `sync_archive_snapshot_one_active` 部分唯一索引限制为一个。
  新库直接包含最终结构，v6-v14 升级复用同一入口。
- 迁移前使用 `VACUUM INTO` 写入 `backups/board.sqlite.pre-v15.*`。补列、表、索引、数据回填或
  schema 版本写入任一步失败时整体回滚；大于 v15 的数据库拒绝打开。
- v1 -> v2 -> v3 顺序迁移在单一 `BEGIN IMMEDIATE` 事务中完成；迁移前用 `VACUUM INTO` 写入可独立打开的源版本快照，命名为 `board.sqlite.v1-backup` 或 `board.sqlite.v2-backup`。失败时主库保留源版本和原表，备份仍可独立打开。
- 首次初始化在 `BEGIN IMMEDIATE` 中一次性导入四个旧 JSON，并写入 `legacy_json_imported_v1`。
- 迁移后不再读写旧 JSON；它们只作为迁移来源和回滚备份。
- 损坏的旧 JSON 记录警告并跳过，不阻止服务启动。
- 项目批量新增、删除及重排、看板状态多字段更新、依赖创建/解除必须在事务中完成。移除项目时，同一事务按 `projectId::` 前缀清理其执行数据，并删除任一侧属于该项目的依赖行。

### Team 双事实源持久化契约

- `sync_task_space.revision` 只由成功的非 no-op 活动快照批次递增；`indexed_revision` 只由成功投影推进。
  `archive_revision` 只由成功 Git 归档导入递增；`archive_indexed_revision` 只由归档索引投影推进。
- 归档同步先在 staging 物化全部文件，单文件 16 MiB、单 TaskSpace 512 MiB 超限时整体失败。
  快照目录完整发布后才写候选快照、不可变历史 fileId、当前文件映射和 revision；导入不得退役
  当前 active 快照。索引事务重新校验候选指针，并在同一事务中退役旧 active、激活候选、写
  Board cache 和 `archive_indexed_revision`。SQLite 或索引失败时，上一份 active 快照、旧 Board、
  revision 和 fileId 下载保持不变。
- 相同内容只更换来源 HEAD 时创建新候选并更新 `source_head/storage_key` 和快照元数据，
  不递增 `archive_revision`；候选指针仍必须经过一次成功索引才能激活。
  清理只删除未受 active/candidate、当前历史 fileId、当前数据库或受管
  `board.sqlite.snapshot.*` 备份引用的目录。
- Team 任务索引的 warm 基线包含活动/归档两个 revision、按任务目录保存的完整 loader 事实、覆盖活动行
  和删除墓碑的目录指纹、稳定 project/workspace 成员、任务详情、人工阶段指纹和最近指标。基线与
  Board cache、两份 indexed revision 在同一事务写入 `sync_task_space_scan_cache.projection_state_json`；
  进程重启后优先复用该状态继续增量投影。状态版本不兼容、JSON 损坏、字段校验失败或任一 revision
  未对齐时才 full 重建。
- Team 服务启动后在后台预热所有未停用的活动 project/taskSpace。预热与正常写入共用 single-flight；
  warm 基线可用时只收敛落后 revision，缓存缺失时才执行首次 full 扫描。
- warm revision 先读取活动表和归档表的轻量元数据，只对新增、修改、删除或移动的任务目录读取正文并
  调用 snapshot Worker。未变化任务不得重读正文或重新解析；合并后仍对全部任务重算父子关系、身份冲突、
  人工阶段、风险和 Board 执行投影。
- 增量 Board 与前缀任务索引必须与同快照 full 重建一致，包括 `project.members`。稳定项目成员使用
  `workspaceMembers`，并与当前全部任务 `assignee/creator` 去重排序后生成 `members`，不能复用旧
  Board 中的参与者集合。
- 每个候选投影在 `BEGIN IMMEDIATE` 中重新校验活动 revision、archive revision、候选快照指针、
  retired/status 和人工阶段指纹。扫描或等待期间出现新 revision 或新候选时，旧投影整体
  superseded，不写 `sync_task_index`、`sync_task_index_tag`、Board cache、assignment、
  `indexed_revision` 或快照 active 指针；下一轮收敛最新候选。
- 索引写入按 `(task_space_id, task_key)` 做差异 UPSERT/DELETE，未变化行的 `board_version` 和
  `updated_at` 保持不变；只对新增、字段变化或标签变化的任务重建标签。禁止在正常 warm 路径固定
  全删全插。
- Board cache、索引、标签、assignment 投影、快照 active/candidate 指针和两份 indexed revision
  必须在同一事务成功或回滚。成功提交后才发布 query revision、SSE、执行快照清理并替换进程内
  warm 状态；失败继续保留上一份一致 Board。
- `sync_task_space_file` 的主键是 `(task_space_id, relative_path)`；删除写墓碑而不是物理删除，供增量
  cursor 获取最后一次删除。
- `sync_task_space_batch` 的主键是 `(agent_id, task_space_id, batch_id)`；请求摘要不同时拒绝相同 batchId。
- `sync_project.baseline_branch` 是项目级同步归属基线。新项目首次 attach 的分支成为基线；已有项目
  字段为空时由 attach 补齐，迁移时优先最早活动 taskSpace。
- `sync_task_merge_evidence` 每项目、每稳定 task ID 最多一条，保存 `tracked-in-head`、完整 HEAD SHA、
  来源/基线分支、任务目录和受信来源 Agent/用户。重复证据只允许相同基线、来源和分支，不覆盖冲突内容。
- `sync_active_agent` 与 `agent_device` 同事务替换；`sync_agent_binding`、cursor 和命令都只能引用当前
  active Agent。
- `sync_task_command` 的 `pending -> delivered -> running -> succeeded|failed|cancelled` 状态变更必须
  使用条件更新；过期 `delivered/running` 租约恢复 `pending`，不能并发执行同一命令。
- 建任务命令（`POST /api/tasks`，`commandType=create_task`）必须带 `projectId` 且等于目标 taskSpace 的
  `project_id`；校验在落库前完成，失败不产生命令也不产生 `sync_task` 行。改派命令可省略 `projectId`，
  填了就必须一致。
- 取消从未被 Agent 领取的建任务命令时，必须在同一事务删除对应的 `sync_task`
  `materialization_state='pending'` 行，并刷新索引；`readPendingTasks` 按
  `materialization_state IN ('pending','claimed') AND archived=0` 投影卡片，只改命令状态会让卡片
  永久停在「规划中」且没有删除入口。`claimed`/`materialized` 行不得删除，仍走
  `rollbackCommandClaim` / 归档语义。
- `sync_conflict` 只保存待处理冲突摘要；`sync_conflict_backup` 只在覆盖服务端时保存双方正文；
  `sync_file_audit` append-only，不保存完整历史正文。
- `sync_task_space_scan_cache` 以 taskSpace、`indexed_revision` 和 `indexed_archive_revision` 隔离，
  `projection_state_json` 保存可校验、可丢弃的 warm 事实，`board_json` 保存最后一份一致 Board；
  只有两份 revision 都已投影时才返回 current Board，旧 revision 不得覆盖新 revision。
- `sync_task_space` 物理删除只能由 `purgeTaskSpace()` 的显式管理员流程执行；删除前严格
  `VACUUM INTO` 备份失败必须中止。删除事务写 `task_space_purged` 后再删除聚合根，子表依赖外键级联。
- `retireTaskSpace()` 保留任务、冲突、文件和审计，只设置 retired 元数据、停用状态、清监听并取消
  未完成命令；索引 Worker 不得把 retired/disabled taskSpace 重新写回 `active`。
- `sync_project_member.trellis_dev_id` 是「只看我的」的唯一依据：查询时用
  `EXISTS (SELECT 1 FROM sync_project_member mine WHERE mine.project_id = t.project_id AND mine.user_id = ?
  AND mine.trellis_dev_id IS NOT NULL AND t.assignee_dev_id = mine.trellis_dev_id COLLATE NOCASE)`
  关联 `sync_task_index.assignee_dev_id`，不得用索引期快照的 `assignee_user_id` 代替——成员 dev id 变更
  不重建索引。成员映射同时参与 Board 查询的 `etag` 与 `cacheKey` 哈希，否则旧结果命中或错误 304。
- 每日 `board.sqlite.snapshot.*` 备份由 `VACUUM INTO` 产生，保留 7 份；备份失败记录告警，不回滚业务。

### 依赖图与风险投影

#### 1. Scope / Trigger

- Trigger：新增 SQLite 表、写接口、详情投影、保存视图条件和首屏风险字段，属于数据库、HTTP 与前端跨层契约变更。

#### 2. Signatures

- SQL：`task_dependency(id, blocker_task_key, blocked_task_key, reason, created_by, created_at, resolved_at)`。
- `POST /api/tasks/dependencies`：请求 `{ blocked: { projectId, taskPath }, blocker: { projectId, taskPath }, reason }`，成功 `201`。
- `DELETE /api/tasks/dependencies`：请求 `{ id }`，成功 `200`。
- `GET /api/board/settings?teamId=`：读取全局或指定团队 WIP，成功 `200`。
- `PUT /api/board/settings`：请求 `{ executionWipLimit, teamId }`，成功 `200`。
- `GET /api/saved-views?teamId=`、`POST/PUT/DELETE /api/saved-views`：全局或指定团队作用域。

#### 3. Contracts

- A blocked by B 固定写为 `blocked_task_key = A`、`blocker_task_key = B`；B 的 `blocks` 由同一行反向生成。
- 活动边 `(blocker_task_key, blocked_task_key)` 唯一；解除只写 `resolved_at`，不删除行。创建/解除时间与对应 `task_event` 同事务。
- 列表只返回 `blockedByCount`、`blocksCount`、活动阻断时长、WIP 状态、开工条件缺口数量和完成条件缺口数量。
- 详情返回活动 `blockedBy` / `blocks`，以及已结束 `resolvedBlockedBy` / `resolvedBlocks`；历史项必须带 `createdAt`、`resolvedAt` 和区间 `durationMs`。
- 当前 WIP 指未归档、身份有效且 `derivedStage === "implement"` 的任务数。上限存 `board_state.executionWipLimit`，默认 `2`、允许 `1`–`9`，只提醒。
- 开工条件对未归档任务在所有阶段计算；进入实现后仍可返回尚未补齐的规划证据。归档任务不再返回开工条件缺口。
- 完成条件不把归档扫描补出的 `archive-gap` 阶段当作实施或检查报告；归档任务仍要求真实报告、验收状态和 commit 证据。
- 保存视图 `blocked` 只接受 `any | blocked | unblocked`；缺失字段按 `any`。
- 保存视图 `team_id = NULL` 表示全部团队全局视图，具体值表示团队视图；`user_board_state.team_id = ''` 同理表示全局 WIP。移除团队成员时删除该团队作用域，保留全局数据。

#### 4. Validation & Error Matrix

| 条件 | 结果 |
| --- | --- |
| 缺失任务、身份冲突、路径越界 | 写入前拒绝，依赖和事件计数不变 |
| 自引用、同向重复活动边 | 拒绝，保留已有边 |
| 新增边使活动图形成二/三/任意长度闭环 | 拒绝，错误包含闭环标题 |
| 原因为空或超过 500 个 Unicode 字符 | 拒绝 |
| 依赖行写入成功但事件失败，或解除更新成功但事件失败 | 整笔事务回滚 |
| WIP 不在 1–9 | 拒绝保存 |
| WIP 达到或超出上限 | 只返回 `at_limit` / `over_limit`，阶段写入继续成功 |

#### 5. Good/Base/Bad Cases

- Good：A 同时被 B、C 阻断时仍显示两条原因；解除 B 后 A 不进入待推进队列，解除最后一条活动边后才进入。
- Base：旧保存视图没有 `blocked` 字段，保持原优先级、标签等筛选结果。
- Bad：解除时物理删除依赖行，导致原因、创建人、创建时间和结束时长永久丢失。

#### 6. Tests Required

- `packages/server/test/database.test.js` / `database-v10.test.js`：新库 v15、v10 监听补列、
  v11 retired/基线/证据结构、v13 -> v14 归档隔离与双 revision、v14 -> v15 快照元数据、
  v6-v14 顺序升级、源版本备份、旧表保留、归档时间回填、失败回滚和大于 v15 拒绝。
- `execution-store.test.js`：缺失、自引用、重复、原因边界、二/三节点环、创建/解除事件回滚、重开和重新创建。
- `execution-projection.test.js`：列表不带完整数组；详情同时返回活动与已结束双向历史；解除区间时长使用 `resolvedAt - createdAt`；开工、完成条件不改变阶段完成状态。
- 真实 HTTP：失败前后依赖与事件计数一致；循环错误含标题闭环。
- 浏览器：创建/解除后刷新一致，解除历史可见，860px 无页面级横向溢出。

#### 7. Wrong vs Correct

Wrong：

```js
if (dependency.resolvedAt) {
  resolvedBlockedKeys.add(dependency.blockedTaskKey);
  return;
}
```

Correct：

```js
if (dependency.resolvedAt) {
  resolvedBlockedKeys.add(dependency.blockedTaskKey);
  resolvedBlockedBy.get(dependency.blockedTaskKey).push(
    dependencySummary(dependency, dependency.blockerTaskKey, relatedTask, dependency.resolvedAt)
  );
  return;
}
```

只记录“曾经解除过”不足以解释阻断成本；历史投影必须保留双方、原因和固定结束时长。

#### Scenario: 开工条件与完成条件投影

##### 1. Scope / Trigger

- Trigger：修改风险派生、`/api/board` 风险摘要、`/api/task` 缺口数组或任务详情的条件检查布局。

##### 2. Signatures

- `deriveTaskRisk(task)` 返回 `{ wipState, dorMissing, dodMissing }`。
- `/api/board` 的任务 `execution.risk` 只返回 `dorMissingCount`、`dodMissingCount` 和 `wipState`。
- `/api/task` 除数量外还返回 `dorMissing: string[]` 与 `dodMissing: string[]`。

##### 3. Contracts

- 未归档任务无论处于规划、实现、检查还是收尾阶段，都必须计算 `dorMissing`；归档任务返回空数组。
- `dodMissing` 只在归档或收尾阶段计算。
- 列表不得返回完整缺口数组；详情可以返回数组，但不得因此携带产物正文或事件正文。
- 前端用户文案统一使用“开工条件”和“完成条件”，内部字段名保持兼容。
- 前端映射未知缺口文本时必须保留原文本，并显示“其他 / 补齐证据”，不能静默丢弃。

##### 4. Validation & Error Matrix

| 条件 | 结果 |
| --- | --- |
| 详情尚未加载，只有数量 | 显示读取中，不把未知数量当成“全部满足” |
| 详情加载失败且没有数组 | 显示“条件明细暂不可用”并禁用“查看明细” |
| 缺口文本没有前端匹配规则 | 归入“其他”，保留原文本和兜底建议 |
| 归档任务 | 不显示开工条件，只显示完成条件结果 |
| 实现中已有开工缺口 | 显示缺口数量，并允许在详情内联展开 |

##### 5. Good/Base/Bad Cases

- Good：实现中任务缺少设计和实施计划时，列表显示“开工条件仍缺 2”，详情展开后显示对应阶段、证据和下一步。
- Base：规划任务只突出开工条件，完成条件显示“暂不适用”。
- Bad：进入实现后把开工缺口清零，导致带着准入问题推进却不可见。
- Bad：在列表响应中包含完整缺口数组、阶段证据或产物正文。

##### 6. Tests Required

- `execution-projection.test.js`：规划、实现、检查和归档任务的开工条件计算，以及完成条件边界。
- `condition-checks.test.js`：全部已知缺口文本、动态验收计数、阶段映射、阶段标签和未知文本兜底。
- 浏览器：1440px、1024px、860px、浅色和深色；实现中“查看明细”内联展开，13 阶段证据保持可见。

##### 7. Wrong vs Correct

Wrong：

```js
if (!task.archived && PLANNING_STAGES.has(task.derivedStage)) {
  // 开始实现后不再计算开工缺口
}
```

Correct：

```js
if (!task.archived) {
  // 开工缺口在所有活动阶段持续可见
}
```

扫描缓存中的 JSON 损坏或 schema 版本不匹配都视为 cache miss。SQLite 打开、schema、迁移和运行期查询失败是致命错误，不回退到旧 JSON。

### 事件、撤销与指标

- `task_event` 保持 append-only。计划字段、人工阶段、依赖创建和依赖解除事件的 `reversible=1`，同一用户操作共享 `correlation_id`；扫描观察和追踪起点不可撤销。
- 详情一次读取最多 1000 条事件并按 `occurred_at DESC, id DESC` 返回；超过窗口时 `eventTruncated=true`。只有窗口内无法确认最新未撤销候选组时才禁用撤销；窗口内已存在可确认候选时可以继续撤销。
- `operation_undone` 只追加补偿事件，payload 保存 `targetCorrelationId`、`targetEventIds` 和恢复摘要，不删除或改写原事件。
- 撤销前必须核对当前投影仍等于目标事件的 `after`；计划、人工阶段或依赖已被后续操作改变时拒绝执行。
- 计划、人工阶段、依赖活动性恢复与补偿事件必须在同一 `BEGIN IMMEDIATE` 事务完成；补偿失败整体回滚。
- 指标由最近事件窗口、当前归档状态和依赖区间实时计算，不持久化聚合值。完整度为 `missing | partial | tracked`；`tracking_started` 只提供追踪起点，不产生阶段停留。
- 归档时间来自归档目录内 `task.json` 的 mtime，移动目录时可能早于最后阶段事件。出现该情况时必须保守返回 `partial` 和明确原因，以最后阶段事件作为保守结束点，不能把不完整时长标成 `tracked`。
- 详情读取事件失败时保留任务基础字段、产物、阶段和依赖，只把事件时间线降为空并用 `historyError`、`metricsError` 暴露局部错误；不能因此拒绝整个任务详情。
- `POST /api/tasks/undo` 在补偿事务成功后必须先刷新 Board 组合快照，并抑制扫描阶段观察，再返回刷新后的任务详情；否则撤销人工阶段后，旧 `boardCache` 仍可能把已删除的 `manualStage` 合并回响应。
- 列表只返回 `summarizeExecutionMetrics()` 的轻量字段；完整 `history`、`metrics` 和事件正文只在 `/api/task` 详情返回。

#### Scenario: 可逆事件、撤销与指标重建

##### 1. Scope / Trigger

- Trigger：新增跨层撤销 API、append-only 补偿事件、详情历史投影和事件驱动指标。改动涉及 HTTP、SQLite 事务、归档稳定身份与前端渲染。

##### 2. Signatures

- `POST /api/tasks/undo`：请求 `{ projectId: string, taskPath: string }`；成功返回补偿 `correlationId`、`eventId`、`targetCorrelationId`、`targetEventIds`、`restored` 和刷新后的 `task`。
- `readExecutionEvents(db, executionTaskKey, limit)`：返回 `{ events, eventTotal, eventLimit, eventTruncated, eventWindowStartAt }`，`limit` 上限 `1000`。
- `buildTaskHistory(options)`：返回倒序事件、截断窗口和 `undo` 元数据。
- `computeExecutionMetrics(options)`：显式接收 `events`、`dependencies`、`archived`、`archivedAt`、`now` 和事件窗口，返回 `missing | partial | tracked` 及证据事件 ID。

##### 3. Contracts

- 可逆事件为 `task_plan_updated`、`stage_manual_confirmed`、`dependency_created`、`dependency_resolved`，共享操作内 `correlation_id` 且 `reversible=1`。
- `operation_undone` 是不可逆补偿事件，payload 至少包含 `targetCorrelationId`、`targetEventIds`、`targetEventType`、`targetLabel` 和 `restored`。
- 撤销前当前计划、人工阶段或依赖状态必须等于目标事件的 `after`；恢复使用 `before`，原事件不得删除或改写。
- 同一事务内完成投影恢复和 `operation_undone` 追加。归档任务、身份冲突任务、没有候选组、候选已撤销或 after-state 已变化时拒绝且不写数据。
- `/api/board` 的 `execution.metrics` 只能是 `summarizeExecutionMetrics()` 摘要；`execution.history`、完整 `metrics` 和事件正文只出现在 `/api/task`。
- `tracking_started` 只提供追踪起点。没有阶段节点为 `missing`；缺少实现/检查节点、跨阶段扫描、事件截断或不可信归档终点为 `partial`；节点完整且归档终点可信才为 `tracked`。

##### 4. Validation & Error Matrix

| 条件 | 结果 |
| --- | --- |
| 计划/阶段/依赖当前值不等于目标事件 after | 400“后续操作已改变当前值”，不追加补偿事件 |
| 同一 correlation 已撤销 | 400“没有尚未撤销的可逆操作”，事件数不变 |
| 补偿事件写入失败 | 计划、阶段或依赖恢复与补偿事件整体回滚 |
| 归档任务或身份冲突 | 写事务前拒绝 |
| 1,000 条截断但窗口内能确认最新候选 | 允许撤销 |
| 截断导致无法确认最新候选 | 禁用撤销并说明窗口原因 |
| 事件表读取失败 | 保留标题、阶段、产物和依赖；`historyError` / `metricsError` 局部显示 |
| `archivedAt` 早于最后阶段事件 | `partial`，使用最后阶段事件作保守结束点，不展示精确数值 |

##### 5. Good/Base/Bad Cases

- Good：计划 A→B 后撤销，投影恢复 A，原更新事件和 `operation_undone` 均可读。
- Base：旧任务只有 `tracking_started`、没有阶段事件，返回 `missing` 和“tracking_started 不计作阶段停留”。
- Bad：撤销通过删除旧事件或把原事件标记为不可见；这会破坏 append-only 历史与跨窗口可重建性。

##### 6. Tests Required

- `execution-history.test.js`：四类撤销分支、after-state 冲突、重复撤销、补偿失败回滚、截断候选、归档和身份冲突。
- `execution-metrics.test.js`：固定 `now` 的确定性、missing/partial/tracked、追踪起点过晚、开放检查、回流、重叠阻断、归档结束边界。
- `execution-projection.test.js`：列表无事件正文、归档稳定身份、详情局部错误隔离、1,001 条事件摘要。
- 真实 HTTP 与浏览器：撤销后 API/Board/详情读回一致；重复失败计数不变；`partial` 不显示精确数值；820px 无页面级横向溢出。

##### 7. Wrong vs Correct

Wrong：

```js
db.prepare("DELETE FROM task_event WHERE id = ?").run(targetEventId);
```

Correct：

```js
withTransaction(db, () => {
  restoreProjectionFromBefore(target);
  appendTaskEvent(db, {
    eventType: "operation_undone",
    payload: { targetCorrelationId, targetEventIds, restored }
  });
});
```

撤销是追加补偿并恢复投影，不是删除或改写历史。

## 刷新与监听

[packages/server/watcher.js](../../../packages/server/watcher.js) 只监听白名单仓库的：

- `.trellis/tasks`
- `.trellis/workspace`
- `.trellis/.developer`

路径统一为 `/`。监听由 `chokidar` 承担（内部仍是平台原生事件，默认不轮询）；网络盘或原生事件不可靠时仍保留手动刷新回退。

事件进入 [packages/server/index.js](../../../packages/server/index.js) 后经过：

1. 默认 `400ms` 防抖，可由 `TRELLIS_WATCH_DEBOUNCE_MS` 调整，最低 `100ms`。
2. 合并多个事件。
3. 若已有 `inflightScan`，写入 `queuedRefresh`。
4. 当前扫描结束后再执行排队刷新，避免最后一次变更丢失。

扫描范围由事件类型决定：

- `tasks/` 下能解析到具体任务目录的事件只调用 `refreshCachedTask()`，刷新该任务。
- `workspace/`、`.developer` 或无法解析到任务目录的 `tasks/` 事件会重扫对应仓库。
- Worker 冷启动、`POST /api/board/refresh` 和 `POST /api/board/refresh/start` 触发仓库级完整扫描；单任务和仓库级增量刷新复用 Worker 内存中的其他仓库结果。

无论本次文件扫描范围多大，`createBoard()` 都会把当前缓存中的全部仓库任务交给 `linkTaskGroups()` 重建跨仓库关系，再生成列表投影。因此监听刷新不是“每次全量重扫全部仓库”；除非同时处理缓存与跨仓库关系，也不要删掉这一步全局关系重建。

## 父子任务

关系来源包括明确 `parent`、`children` 和约定的 `meta.*Task`。仓库允许跨项目引用。冲突、缺失、自引用和循环会产生警告；关系无效时父任务停止继承子任务进度。

父任务只在子任务具备实现、检查等真实证据时汇总对应阶段，不凭空补齐父任务的规划阶段。

## 修改检查

- [ ] schema v16 新增权威任务/租约和按目标用户排队的命令，同时保留 v15 的完整本地快照元数据、归档文件大小/MIME/存储键、活动和归档双 revision；旧依赖、归档、团队和 Git 表仍可打开，大于 v16 的版本仍被拒绝。
- [ ] v10 -> v11 幂等补监听列，v11 -> v12 幂等补 retired、基线、证据表和索引，v13 -> v14 隔离归档，v14 -> v15 补快照元数据；v6-v14 顺序迁移成功；源版本备份可独立打开，旧数据保留和迁移失败回滚正确。
- [ ] 基线 taskSpace 已有同一稳定任务 ID 时，默认任务查询、计数、筛选和分页只返回基线副本；来源快照仍可显式读取。
- [ ] 扫描只把包含 `task.json` 的目录认作任务。
- [ ] 新证据文件已加入读取和缓存签名范围。
- [ ] Team 缓存失效只按 taskSpace revision 进行。
- [ ] E2E 计划/否定/完成三种语义均有测试。
- [ ] 输出结构不兼容时更新 `SCAN_SCHEMA_VERSION`。
- [ ] 列表摘要保留证据计数和 Design 有效性，但不泄漏完整依赖数组、事件或产物正文。
- [ ] 依赖创建/解除与事件同事务，所有失败场景不产生部分写入。
- [ ] 列表只返回风险摘要，详情才返回完整 `blockedBy`、`blocks`、原因、时长和开工、完成条件明细。
- [ ] 首次追踪只建立基线，不补造迁移前阶段事件。
- [ ] 身份冲突清除后不会从冲突快照补写虚假阶段变化。
- [ ] 删除或重命名任务后缓存能清理旧项。
- [ ] 移除项目时同一事务清理对应 `task_stage` 和执行扩展数据，且不会误删相似项目 ID 的记录。
- [ ] Team 活动快照只读取活动 `.trellis/tasks/<task-dir>/**`；归档只读取
      `sync_archive_file` 元数据和 `archive-snapshots/`，不依赖 `data/projects/**`、workspace
      或 HTTP 请求栈中的 Git 子进程。
- [ ] 归档 Git 导入只接受 `.trellis/tasks/archive/<YYYY-MM>/<task-dir>/<file>` 的全部普通文件，
      staging 完整发布后只写候选；索引成功事务同时激活候选、写 Board cache 并推进
      `archive_indexed_revision`。失败时上一份 active 快照、revision、fileId 下载和 Board cache
      保持可用。
- [ ] Team 每日数据库快照使用 `VACUUM INTO`，保留最近 7 份且备份失败不阻塞服务。
