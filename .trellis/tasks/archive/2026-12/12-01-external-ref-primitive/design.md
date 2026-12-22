# 设计：平台级外部引用原语

配套 `prd.md`。所有文件路径相对仓库根 `/opt/app/work/github/trellis-board`。

## 1. 总体结构

```
witops-core (插件)               宿主 (plugin-host / sdk)              团队服务端
─────────────────               ───────────────────────              ──────────────
provider.js                      ctx.external.claim/find/…            /api/external-refs
  (type,bizId) → namespace/ref     ↓ 用 agent 凭据转发                   ↓
links.js 三源 file|shadow|server  protocol.js 超时/权限映射            task_external_ref
dispatch.js 导入流程编排                                                ↑
panel 状态徽标                                                   派生 job ← sync_task_space_file
                                                                         ↑
                                                        task.json.meta.external[]（插件写入）
```

三条铁律：

1. **文件仍是任务真源**，数据库只存派生事实与关联事实。
2. **插件不碰 HTTP**：能力层代理，沿用 agent 凭据与审计主体。
3. **平台不认识 provider**：`namespace`/`ref` 全程不透明。

## 2. 身份：`task_uid`

- 生成：`task.py create` 写 `task.json.uid = uuidv7()`。
- 落点：`.trellis/scripts/common/task_store.py` 的 `task_data` 字典（约 `:579`）+ 写盘路径。
- 兼容：读不到 `uid` 时用 `f"{project}:{slug}"` 兜底（仅用于迁移窗口，派生时标记 `legacy=1`）。
- 命令：`task.py migrate-uid [--dry-run] [--all]`，幂等，写审计到 `.trellis/.state-events.jsonl`。
- 迁移：`task.json.meta.witops` → `task.json.meta.external[]`（由插件侧命令完成，服务端不解析旧形状）。

`meta.external` 形状：

```jsonc
{ "external": [ { "namespace": "witops@prod", "ref": "workitem:T173768",
                  "payload": { "code": "T173768", "title": "…", "url": "…" } } ] }
```

## 3. 数据模型（`packages/server/database-sql/v15.js`）

```sql
CREATE TABLE IF NOT EXISTS task_external_ref (
  id                     TEXT PRIMARY KEY,
  task_uid               TEXT NOT NULL,
  project_id             TEXT NOT NULL,
  namespace              TEXT NOT NULL,
  ref                    TEXT NOT NULL,
  state                  TEXT NOT NULL CHECK (state IN ('reserved','active','conflict','revoked')),
  task_key               TEXT,
  payload_json           TEXT NOT NULL DEFAULT '{}',
  reservation_id         TEXT,
  reservation_expires_at TEXT,
  owner_plugin_id        TEXT,
  legacy                 INTEGER NOT NULL DEFAULT 0,
  archived               INTEGER NOT NULL DEFAULT 0,
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS task_external_ref_live_ref
  ON task_external_ref(namespace, ref) WHERE state IN ('reserved','active');
CREATE UNIQUE INDEX IF NOT EXISTS task_external_ref_live_task
  ON task_external_ref(task_uid, namespace) WHERE state IN ('reserved','active');
CREATE INDEX IF NOT EXISTS task_external_ref_project
  ON task_external_ref(project_id, namespace, state);
CREATE INDEX IF NOT EXISTS task_external_ref_task
  ON task_external_ref(task_uid);
```

设计说明：

- 唯一索引限定 `reserved/active`，因此 `conflict`/`revoked` 可共存，历史可追溯。
- `task_key` 只是展示缓存，允许过期；查询以 `task_uid` 为准。
- `payload_json` 由插件写入（展示快照），平台原样透传，不解析、不校验语义。
- `owner_plugin_id` 用于冲突排查，不参与唯一性。

## 4. 状态机

```
              claim(ttl)           confirm(插件写入 meta.external 后派生)
    ∅ ────────────────► reserved ─────────────────────► active
                          │  ▲                             │
             expire/TTL   │  │ release                     │ 第二个任务声明
                          ▼  │                             ▼
                       revoked                        conflict
                          ▲                                │
                          └────────── resolve ─────────────┘
                                    （人工裁决 → active/revoked）
```

| 跃迁 | 触发 | 审计 |
|---|---|---|
| `∅→reserved` | `POST /claim` | `external_ref.claim` |
| `reserved→active` | 派生发现同一 `(namespace, ref)` 且 `task_uid` 匹配 | `external_ref.confirm` |
| `reserved→revoked` | `POST /release`、TTL 过期 | `external_ref.release` / `.expire` |
| `active→revoked` | `POST /unbind`、`meta.external` 删除后重建 | `external_ref.unbind` |
| `active→conflict` | 另一 `task_uid` 声明同一对 | `external_ref.conflict` |
| `conflict→active/revoked` | `POST /repoint` 或裁决接口 | `external_ref.resolve` |

## 5. 派生流程

派生点：`packages/server/team/snapshot/apply.js`（`sync_task_space_file` 之后）。

```
apply 上传 task.json
  → 解析 meta.external[]（缺字段 → 什么都不做）
  → 对每条：
      找到 (namespace, ref) 的 live 行
       · 不存在            → 插入 active（来源 file）
       · 同 task_uid       → 更新 payload/task_key（幂等）
       · 不同 task_uid     → 该行改 conflict + 新行写 conflict，告警
  → 对本 task_uid 在本 namespace 下、但不在 meta.external 里的 live 行 → revoked
```

注意：**只处理本次文件里出现的 namespace**，不做全局 delete-all，避免单文件覆盖全量状态。
全量重建由 `packages/server/team/task-index/materialize.js` 的独立 job 完成
（遍历 `sync_task_space_file` 最新版本，逐 namespace 重建，输出差异报表）。

## 6. HTTP API（`packages/server/team/http/routes/links.js`）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/external-refs/find?namespace=&ref=` | 项目读 | 返回 live 行（含 `taskKey`、`payload`、`state`） |
| GET | `/api/external-refs/list?namespace=&projectId=&taskUid=&state=` | 项目读 | 分页，默认排除 `revoked` |
| POST | `/api/external-refs/claim` | 项目写 | body `{namespace, ref, taskUid, projectId, payload?, ttlSeconds?}` |
| POST | `/api/external-refs/release` | 项目写 | body `{reservationId}` 或 `{linkId}` |
| POST | `/api/external-refs/unbind` | 项目写 | body `{linkId}`；幂等 |
| POST | `/api/external-refs/repoint` | 项目写 | body `{linkId, taskUid}`；写 `repoint` 审计 |

错误码：`EXTERNAL_REF_CONFLICT`(409，带 `holder: {taskUid, taskKey, state}`)、
`EXTERNAL_NAMESPACE_FORBIDDEN`(403)、`EXTERNAL_REF_NOT_FOUND`(404)、
`EXTERNAL_REF_INVALID`(400)。

限流：与现有项目级写接口一致；`claim` 额外按 `(namespace, ref)` 做 1s 去抖。

## 7. 宿主能力层

`sdk.js` 新增：

```js
ctx.external = {
  claim(input),      // { namespace, ref, taskUid, projectId, payload?, ttlSeconds? }
  find({ namespace, ref }),
  list({ namespace?, projectId?, taskUid?, state? }),
  release({ reservationId }),
  unbind({ linkId }),
  repoint({ linkId, taskUid }),
}
```

- 转发：宿主用 agent 凭据调用服务端，注入 `ownerPluginId = ctx.plugin.id`。
- 校验：`namespace` 必须命中 `plugin.json.externalNamespaces` 中某项或以 `x.` 前缀为其扩展。
- 超时：`claim` 10s、`find/list` 5s；失败抛结构化错误，插件按 `file` 降级。
- 协议：`protocol.js` 增加 `external` 方法组与权限映射；`plugin-runtime` 能力表同步更新。

## 8. witops-core 适配

新增 `plugins/witops-core/provider.js`：

```js
export const NAMESPACE_PREFIX = 'witops';
export function namespaceOf(config) { return `witops@${config.instance || 'prod'}`; }
export function refOf(type, businessId) {
  const kind = type === 3 ? 'story' : 'workitem';
  return `${kind}:${type === 3 ? businessId : businessId}`;
}
export function payloadOf(item) { return { code, title, status, priority, url, assignee }; }
export function typeOf(ref) { /* 'story:…' → 3，其余 → 4 */ }
export function parseRef(ref) { /* → { kind, id } */ }
```

`links.js` 三源（`TRELLIS_WITOPS_LINKS`）：

- `file`：现状逻辑（读 `meta.witops`），不调用服务端。
- `shadow`（默认）：先查服务端，再对账文件；不一致时写 `pendingSync` + 日志告警，行为以文件为准。
- `server`：以服务端为准，文件仅作缓存；服务端不可达时降级写 `pendingSync`。

导入流程（`dispatch.js`）：

```
find(namespace, ref)
 ├ 命中他人任务 → 返回冲突卡片（不建任务）
 ├ 命中本任务   → 更新 baseTaskVersion，跳过
 └ 未命中       → claim(ttl 300) → 写 task.json（含 meta.external）→ 上传 → confirm
                  任一步失败 → release(claim)
```

离线：`claim` 抛网络错误 → 仍创建任务并写 `meta.witops.pendingSync = true`，
后台 `schedule` 每 5 分钟重试 claim，成功后清标记。

面板（`panel/app.js`）：状态列增加徽标 `已承接`（另一任务持有）、`冲突`（多任务声明）、
`待同步`（离线）；行内 kebab 菜单提供「解绑关联」「改指当前任务」，二次确认后调用
`/item-detail/action`（面板新增 `POST /item-detail/action` 路由，转发 `unbind/repoint`）。

## 9. 迁移与灰度

1. 发布服务端（`v15` + 路由 + 派生），此时无数据，开关 `TRELLIS_EXTERNAL_REFS=off` 默认关。
2. 发布插件（`provider.js` + `links.js` 三源），默认 `shadow`。
3. 客户端逐个升级；`task.py migrate-uid` 与 `meta.external` 回填在各仓库本地执行一次。
4. 观察 1 周：`shadow` 差异、冲突数、`pendingSync` 存量。
5. 切 `server`；保留 `file` 回退开关至少一个版本。

回滚：`TRELLIS_EXTERNAL_REFS=off` + `TRELLIS_WITOPS_LINKS=file`，数据库表保留不动
（`revoked` 写审计，不物理删除）。

## 10. 测试矩阵

| 层 | 用例 |
|---|---|
| 服务端单测 | 派生幂等、改名后按 uid 命中、`meta.external` 删除 → revoked、全量重建、TTL 过期、并发 claim 唯一索引 |
| 服务端路由 | find/list/claim/release/unbind/repoint 权限与错误码、审计事件 |
| 宿主 | 能力转发、namespace 越界 403、超时降级、审计主体正确 |
| 插件 | `provider.js` 映射、三源切换、离线 pendingSync 补账、面板徽标与确认弹窗 |
| 端到端 | 两台客户端（两个 agentId）并发导入同一工作项，一成一冲突；改名/归档后仍可查 |

## 11. 工作量

| 里程碑 | 内容 | 人日 |
|---|---|---|
| M0 | 插件边界收窄（P0） | 2 |
| M1 | `task_uid` + 迁移命令 | 1 |
| M2 | `v15` + 派生 + 全量重建 | 1.5 |
| M3 | API + 权限 + 审计 | 1.5 |
| M4 | 预占/TTL/冲突状态机 | 1 |
| M5 | 宿主能力 + `externalNamespaces` | 1 |
| M6 | 插件适配 + 面板 | 2.5 |
| M7 | 测试、文档、灰度与回滚演练 | 1.5 |
| 合计 | | **12** |
