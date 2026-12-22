# PRD：平台级外部引用原语（任务 ↔ 外部内容关联）

- 任务目录：`.trellis/tasks/12-01-external-ref-primitive`
- 创建人：kanyifei ／ 状态：planning（等 PRD 评审）
- 工作类型：fullstack ／ 复杂度：complex ／ 优先级：P1
- 首个 provider：`witops-core`（WitOps 需求/任务/缺陷/工单）

## 1. 背景

`witops-core` 把 WitOps 工作项导入 Trellis 时，唯一持久化的绑定是任务文件里的
`task.json.meta.witops = { source: 'witops', businessType, businessId, baseTaskVersion }`
（写入 `plugins/witops-core/dispatch.js:717`，读取 `plugins/witops-core/links.js:23`）。

这套做法在单机单副本时够用，在团队 + 多 worktree 场景下已经暴露四类问题：

| 问题 | 现场证据 |
|---|---|
| 身份不稳 | 任务索引键是 `projectId::相对目录`（`packages/server/plugins/task-service.js:110`），目录改名/归档断链 |
| 跨机器不可见 | 绑定只在本地文件；另一台机器导入同一工作项，服务端无从判断 |
| 并发重复 | 去重只在单机内存（`witops-core` 插件进程态），多客户端必然重复导入 |
| 反向不可查 | 「这个 WitOps 任务在哪些 Trellis 任务里」只能全盘扫 `task.json` |
| 元数据丢失 | 服务端已存每个 `task.json` 全文（`packages/server/database-sql/v11.js:74` `sync_task_space_file(content_text, …)`），但 `team_task_index`（`packages/server/database-sql/v04.js:257`）不含 meta，查询走不到 |

服务端**已经有**需要的原料：每个项目的全量任务文件快照、任务快照里的 `taskId`
（`packages/shared/task-snapshot.js:169`）、以及 `packages/server/team/witops-agent-audit.js`
这类已有的审计落点。缺的是「平台级、通用、可仲裁的关联事实」。

## 2. 设计立场（上一轮评审的关键修正）

平台**不理解**任何 provider 语义。关联的双方是：

- 平台侧：`task_uid`（强身份，跨机器/改名/归档稳定）
- 外部侧：`(namespace, ref)` —— **两个不透明字符串**，由插件定义与解析

因此表里没有 `provider` 枚举列、没有 `external_type`、没有 URL/环境列，代码里也不出现
`if (provider === 'witops')`。环境维度折进 namespace（例如 `witops@prod`），插件只能在
`plugin.json` 的 `externalNamespaces` 声明范围内操作，由宿主强制。

## 3. 目标 / 非目标

**目标**

1. 服务端持久化「任务 ↔ 外部内容」关联，具备唯一性与仲裁能力。
2. 关联身份用 `task_uid`，不依赖目录名、项目路径、机器。
3. 宿主以通用能力 `ctx.external.*` 暴露给插件，插件不得直连服务端 HTTP。
4. `witops-core` 成为第一个 provider：导入、展示、解绑、重指都走新原语。
5. 保留离线/降级：服务端不可达时仍能本地导入（标记待同步），恢复后补齐。
6. 收窄插件越权面：`ctx.env` 白名单、`ctx.store` 配额、`ctx.tasks.list` 显式 scope、
   `ctx.tasks.updateMeta` 的 meta 校验。

**非目标（本期不做）**

- 不做通用「外部同步引擎」（双向字段同步、自动状态回写仍是插件职责）。
- 不做跨 provider 的关联合并/去重策略 UI。
- 不把 `.trellis` 存储从文件迁到数据库（文件仍是任务真源，数据库只存派生事实）。
- 不给插件开放数据库读写句柄（见 §7 安全边界）。

## 4. 需求

**R1 身份**：`task.json` 新增 `uid`（uuidv7）。`task.py create` 写入；存量任务用
`task.py migrate-uid` 补写；读取兜底 `project:slug`（用于迁移窗口内的老文件）。

**R2 关联表**：服务端新增 `task_external_ref`，字段与索引见 `design.md` §3；
`(namespace, ref)` 在 `reserved/active` 状态下全局唯一；`(task_uid, namespace)` 同样唯一。

**R3 状态机**：`reserved → active → conflict | revoked`，允许 `reserved → revoked`、
`active → revoked`、`conflict → active`（人工裁决）；所有跃迁写审计。

**R4 派生**：`sync_task_space_file` 写入后，从 `task.json.meta.external[]`
（`[{namespace, ref, payload?}]`）派生关联；文件里没有该字段则不动数据库
（**不做 delete-all 重建**）。全量重建由独立 job 承担。

**R5 API**：`/api/external-refs` 提供 `GET /find`、`GET /list`、`POST /claim`、
`POST /release`、`POST /unbind`、`POST /repoint`；权限沿用项目级读/写；
冲突返回 `409 EXTERNAL_REF_CONFLICT` 并带 holder 信息。

**R6 预占**：`claim` 支持 `ttlSeconds`（默认 300）；到期由定时任务释放并写审计。

**R7 能力层**：SDK 新增 `ctx.external.claim/find/list/release/unbind/repoint`；
宿主用 agent 凭据转发服务端，插件不能自拼 HTTP。

**R8 namespace 归属**：`plugin.json` 新增 `externalNamespaces: string[]`；
宿主校验插件的 namespace 是否在声明内，越界直接 `403 EXTERNAL_NAMESPACE_FORBIDDEN`。

**R9 provider 适配（witops-core）**：

- 新增 `provider.js`：`(businessType, businessId) → { namespace, ref, payload }`，
  `namespace = witops@<instance>`，`ref = workitem:T173768` / `story:R35872`。
- `links.js` 支持三源：`file`（旧）/ `shadow`（双读校验）/ `server`（新），由
  `TRELLIS_WITOPS_LINKS` 切换，默认 `shadow`。
- 导入流程改为 `find → claim(ttl) → create → updateMeta(meta.external) → confirm`，
  失败回滚释放预占；离线时写 `pendingSync` 并在恢复后补 claim。
- 面板展示三种额外状态：`已承接`（同 namespace 另一任务持有）、`冲突`（多任务声明）、
  `待同步`（离线未确认），并提供「解绑」「改指当前任务」入口（确认弹窗）。

**R10 插件边界收窄**（独立子任务 P0，先于其它落地）：

- `ctx.env` 改 manifest 白名单（`plugins/*/index.js` 当前零使用，风险低）。
- `ctx.store` 加单插件配额（默认 5MB/1000 键），超限报 `PLUGIN_STORE_QUOTA`。
- `ctx.tasks.list` 默认只扫当前 repository；跨项目必须 `scope: 'all'` 且持 `tasks:read:all`，
  并写审计（现有三处调用点：`witops-workbench:786`、`scenario-copilot:1372`、
  `witops-core/links.js:23`）。
- `ctx.tasks.updateMeta` 的 meta 做 schema 校验（拒绝 `meta.witops` 之外的任意 provider 键，
  只允许平台命名空间 `witops`、`external`）。

## 5. 验收标准

| # | 验收 |
|---|---|
| AC1 | 两台客户端先后导入同一 WitOps 工作项：第二个得到 `409 EXTERNAL_REF_CONFLICT`，UI 提示已有 Trellis 任务，不新建任务 |
| AC2 | 任务目录改名后，关联仍可查到（按 `task_uid`）；`task.py migrate-uid` 后老任务同样成立 |
| AC3 | `task.json` 删除 `meta.external` 后，全量重建 job 能把关联清成 `revoked`，不会残留 active |
| AC4 | `claim` 带 TTL：不确认则过期释放，第二个任务随后可 claim 成功 |
| AC5 | 同一任务重复 claim 同一 `(namespace, ref)` 是幂等成功，不产生重复行 |
| AC6 | 插件调用未在 `externalNamespaces` 声明的前缀 → 403，且审计可见 |
| AC7 | `TRELLIS_WITOPS_LINKS=shadow` 时，文件与数据库不一致会在日志与面板「待同步」中暴露，且不阻塞导入 |
| AC8 | `TRELLIS_WITOPS_LINKS=file` 可整体回退，旧流程行为不变 |
| AC9 | 服务端不可达时导入成功并标记待同步；恢复后自动补 claim，无需人工 |
| AC10 | 所有跃迁（claim/confirm/release/unbind/repoint/expire/conflict）都有审计记录 |
| AC11 | 现有 179 个插件测试 + 服务端 581 项测试全绿；新增测试覆盖上述路径 |
| AC12 | `packages/web` 无任何 provider 专有逻辑（grep `witops` 只允许出现在插件目录） |

## 6. 子任务分解

| 子任务 | 范围 | 依赖 | 预估 |
|---|---|---|---|
| `12-01-extref-p0-plugin-boundary` | env 白名单、store 配额、tasks.list scope、meta 校验 | — | 2d |
| `12-01-extref-task-uid` | `task.json.uid`、`task.py migrate-uid`、`meta.external` 回填 | — | 1d |
| `12-01-extref-server-schema` | `v15` 迁移、派生挂载、全量重建 | task-uid | 1.5d |
| `12-01-extref-server-api` | `/api/external-refs` 路由、权限、错误码、审计 | server-schema | 1.5d |
| `12-01-extref-reservation` | 预占、TTL、冲突状态机、裁决流程 | server-api | 1d |
| `12-01-extref-host-capability` | `ctx.external.*`、`externalNamespaces` 校验、协议超时 | server-api | 1d |
| `12-01-extref-witops-provider` | `provider.js`、三源 `links.js`、面板状态与解绑/重指 | host-capability | 2.5d |
| `12-01-extref-rollout` | 测试矩阵、spec/README、灰度开关、回滚演练 | 全部 | 1.5d |

合计约 **12 人日**（正文估算 11.5~12）。

## 7. 安全边界（明确不做）

- 不向插件暴露数据库句柄或 SQL 能力（写永不开放；读若将来开放，只能是服务端定义、
  带 `authorize` 的只读 view）。
- 插件不得自拼服务端 HTTP：能力层由宿主转发，沿用 agent 凭据。
- `externalNamespaces` 之外的前缀一律拒绝，杜绝插件互相覆盖关联。

## 8. 风险与回滚

| 风险 | 缓解 |
|---|---|
| `task_uid` 迁移不完整导致关联丢失 | 双写窗口：`meta.external` 与 `meta.witops` 并存；`shadow` 模式做一致性对账 |
| 服务端派生与插件写入竞争 | 派生只认文件、插件只认 API；`claim` 幂等、`(namespace, ref)` 唯一索引兜底 |
| 团队服务不可用阻断导入 | `file` 降级 + `pendingSync` 补账 |
| 插件边界收窄打挂现有插件 | P0 先做，`ctx.env` 零使用已验证；`store` 配额只对超限插件生效并打日志 |
| 迁移期双源不一致 | `shadow` 默认、面板暴露差异、可一键切回 `file` |

## 9. 变更记录

- 2026-12-01 初稿（评审前）。相对讨论稿的关键变更：去掉 `provider` 枚举与 `external_type`，
  改为不透明 `namespace/ref`；namespace 由 `plugin.json` 声明并由宿主强制；派生只解析通用
  `meta.external`，`meta.witops` 留给插件自行迁移。
