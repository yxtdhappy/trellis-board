# WitOps 核心能力（witops-core）

给其他插件提供 业务系统 标准能力的 provider。该目录不进入 Git，按需手动复制/打包分发。

## 能力

| capability | 方法 | 说明 |
| --- | --- | --- |
| `witops.workitems` | `mine` | 当前用户的工单 / 缺陷 / 需求 / 任务，附带 Trellis 关联任务 |
| `witops.workitems` | `requirement.get` / `requirement.query` | 需求详情 |
| `witops.workitems` | `requirement.resolve` | 按 `REQ-xxxx` 编号或标题解析 需求 |
| `witops.workitems` | `requirement.tree` | 需求下的任务树、负责人、工时 |
| `witops.workitems` | `task.listByRequirement` | 按需求批量取任务 |
| `witops.workitems` | `task.get` | 任务详情 |
| `witops.worklogs` | `summary` | 批量汇总需求总工时 |
| `witops.actions` | `requirement.updateStatus` / `task.updateStatus` / `task.assign` | 状态与负责人写操作 |
| `witops.dispatch` | `preview` / `task.create` / `task.batchCreate` / `task.syncRecent` | 预览草稿、创建 Trellis 任务、批量创建、同步最近工作项 |
| `witops.dispatch` | `imported.list` / `auth.login` / `auth.logout` / `auth.status` | 已导入列表与登录态 |

读能力可以被其他插件消费；写能力需要 consumer 在 `requires` 中显式声明。Trellis 关联读取 `task.json` 的 `meta.witops`（由 `witops-intake` 写入）。

## 数据源与筛选

- `types` 默认 `[0, 2, 3, 4]`：`0` 工单、`2` 缺陷、`3` 需求、`4` 任务。发版单（1）与合理化建议（5）暂不支持。
- `GET /mine` 支持 `types`、`code`、`name`、`priority`、`status`、`categories`、`allUsers`、`refresh`；缓存 key 会带上这些条件。
- `categories` 只在 `type=2` 时生效，且不下发给 `nodeTask/page`：平台 mapper 把分类映射到不存在的 `business.category` 列，任何分类值都会 500。插件改为拉取最多 `categoryScanSize`（默认 200）条缺陷后按 `categoryDicConfigCode` / 名称本地过滤。
- `GET /filters` 返回类型、状态、优先级、缺陷分类等可选值，面板用它渲染筛选器。
- 列表项带 `kind`（`workOrder` / `bug` / `requirement` / `task`）、`kindLabel`、`typeName`、`category`、`module`、`iteration` 等字段，供面板做四类视觉区分。

## 创建与预览

- `preview` 返回 `draft`（含 `taskMarkdown`、`prd`、`meta`）与 `children`（需求已拆分的子任务），面板据此预览后再确认创建。
- 已存在任务也返回 `draft`：优先读现有 `task.md`；旧任务没有 `task.md` 时回退 `prd.md` / `task.json.description`，并在面板标注实际来源。
- `task.create` 支持 `baseBranch`（写入 `task.json` 的 `base_branch`，作为 PR 目标分支）、`workType`（`backend` / `frontend` / `fullstack` / `research` / `docs`）、可选 `taskType`（`simple` / `complex` / `research`，不传则由 agent 后续分类）与 `includeChildren`（需求默认连同子任务一起创建）。
- 面板创建对话框只要求任务类型（`workType`）；`workType` 默认按平台分类映射：`前端开发` → `frontend`、`后端开发` → `backend`，其他分类留空，不静默默认后端；`taskType` 不在面板选择、不从分类推断。
- 需求创建时先建父任务，再用 `--parent` 建子任务；已存在父任务时只补建缺失的子任务，单次上限 30 个。
- 本地分支列表来自宿主的 `trellis.projects.branches`（只读 `refs/heads`，15s 缓存）。

## 面板内联详情

- `GET /item-detail?type=<0|2|3|4>&id=<businessId>` 返回
  `{ item, children, childrenError, source, fetchedAt }`：`item` 与列表同源（`normalizeItem`）再补
  `description`、`attachments`、`expectHour`、`creator`、`createdAt`、`env`；`type=3` 附带
  `children`（`task/childTask` 拍平，子任务标题在 `name` 上）。
- 读取顺序与下发一致：`nodeTask/detail` → 需求回退 `story/detail`、其余回退 `task/detail`，
  `source` 标明实际命中的接口。会话失效回 401、工作项不存在回 404、参数非法回 400，
  面板据此提示「重新登录 / 不存在 / 重试」。
- 面板弹窗在 iframe 内渲染，不再跳浏览器 WitOps 页面，因此不会和浏览器会话争抢同一个 token。
  描述 HTML 由 `panel/sanitize-html.js` 白名单解析成节点树后逐节点 `createElement`，
  **不要新增 `innerHTML` 路径**，也不要为它放宽 sandbox。
- 每行只有两处可点：**标题**（打开该条目详情）与**需求列**（打开关联需求详情）；编号是纯文本标识。
  两处都用链接色 + hover 下划线，和普通文本区分开。
- 面板与弹窗里没有任何跳转 WitOps 的链接，`Ctrl/⌘/Shift` 点击与中键点击也不会新开标签。

## 外部关联（平台级绑定）

WitOps 工作项与 Trellis 任务的关联由平台原语承载，不再只靠 `task.json.meta.witops`：

- 权威事实：`task_external_ref` 表。`(namespace, ref)` 全局唯一，冲突时进入 `conflict` 等待裁决。
- 稳定身份：`task_uid` 取 `task.json.uid || task.json.id`；旧数据里的 slug 行会在同一 `task_key` 认领时惰性改写。
- `ref` 由本插件定义：需求 `requirement:<id>`，缺陷/任务/工单 `workitem:<id>`；`namespace` 固定为 `witops@prod`（可用 `config.externalNamespace` 覆盖）。
- 自动建任务仍会 best-effort 镜像 `task.json.meta.external = [{ namespace, ref, payload }]`；手动关联以 DB 为准，活跃任务再镜像，**归档任务只写 DB**，不会重建 `task.json`。
- 插件通过 `ctx.external.*` 认领/查询/解绑；能力不可用或冲突时**不阻断建任务**，面板里显示「待同步」「冲突」徽标。
- 关联数据源由 `config.linksSource` 控制：`file`（只读 task.json）、`shadow`（默认，DB 为准、文件补状态）、`server`（只读服务端）。
- 手动关联入口：面板列表 Trellis 列的「关联」按钮与详情弹窗的「关联 Trellis 任务」；接口为 `GET /trellis-tasks`、`POST /link`、`DELETE /link`，冲突返回 409（`TRELLIS_TASK_OCCUPIED` / `WITOPS_ITEM_LINKED`）。

## Agent 创建 API

桌面插件宿主在 `plugin-agent-api.json` 暴露 `witops-core` 的短生命周期 API 地址和 Bearer token。API 复用插件现有 WitOps 登录态，不接受密码或 WitOps token：

- `GET /agent/status`：插件、登录态和能力状态。
- `GET /agent/requirement?code=R...`：读取需求并按 `storyId` 派生产品/项目、模块、迭代、优先级、处理人和排期。
- `GET /agent/catalog/{projects,modules,users,dictionaries}`、`GET /agent/flows`：补齐字段。
- `bugReason` 来自 `systemConfig/query` 的 `configType=0` 配置树，不使用 `bugCategory` 充当缺陷原因。
- `POST /agent/preview`：只读预检，返回规范化 payload、字段来源、缺失字段、流程、`payloadHash` 和 `idempotencyKey`。
- `POST /agent/create`：用户确认后创建任务或 Bug；要求 `confirm=true`、同一幂等键和 hash。
- `GET /agent/operation?idempotencyKey=...`：查询保存、流程、核验和 Trellis 关联阶段。
- `POST /agent/link`：重试 `task.json.meta.witops` 写回。

本 API 只支持任务和 Bug，不支持创建需求；所有请求带 `requestId`，阶段日志不记录正文、附件或凭据。
`operation.ok=true` 只表示整个创建和核验流程已完成；HTTP `202` 响应同时返回
`ok=false`、`pending=true` 和可恢复的 `operation.stage`。

## Agent Skill 分发

插件内置 `agent-skill/witops-workitem`，通过宿主的 `agent-skills:write` 权限安装到
Claude Code、Codex、OpenCode、Pi、OMP、Antigravity 和 DSH 的技能目录。安装使用
`.witops-managed.json` 记录版本和文件哈希；用户修改过的受管文件不会被覆盖。

同步时机：

- 插件首次启动或重新启用；
- 关联仓库发生变化；
- 插件运行期间每 5 分钟；
- skill 或插件内容变化后的下一次同步。

插件停用时不修改项目文件。已有关联项目只安装到实际存在的 Agent 目录；之后新增的
Agent 目录由周期同步补齐。

## 任务产物契约

WitOps 同步下来的任务目录包含：

- `task.md`：平台原文（front matter + 标题、类型、状态、负责人、优先级、描述、子任务清单）。这是任务内容的真源。
- `prd.md`：一行占位事实（平台原文在 `task.md`，本文件尚未生成），不含流程步骤；正式 PRD 由当前 Trellis 流程生成。
- `task.json`：`meta.witops` 记录 `id`、`type`、`typeName`、`parentBusinessId` 等字段。

下游消费者读取任务内容时应优先读 `task.md`；`prd.md` 若仍是占位内容（含「prd.md 尚未生成」或「平台原文在 `task.md`」），不应作为需求上下文使用。

## 配置

```json
{
  "id": "witops-core",
  "module": "./plugins/witops-core/index.js",
  "enabled": true,
  "config": {
    "baseUrl": "http://witops.weintdata.cn",
    "gatewayPrefix": "/appgw",
    "taskServicePrefix": "/weint-witops-service",
    "adminServicePrefix": "/system-mng",
    "platform": "MOM_WEB",
    "path": "/weint-witops-web/dashboard/mine",
    "userId": 123,
    "credentials": {
      "mode": "token",
      "token": "<token>",
      "account": "",
      "password": ""
    }
  }
}
```

- `credentials.mode` 支持 `token` 或 `password`。`password` 模式会调用 `/system-mng/sysUser/login`，并把 token 存在插件 store 中。
- `userId` 不填时依次从登录响应、JWT 的 `account.id`、`GET /api/sysUser/findUser` 推断。
- `baseUrl` 只填站点根地址，不要带 `/appgw`；路径前缀由 `gatewayPrefix` 等配置拼接。
- 真实 业务系统接口需要 `Weareint-Token`、`Weareint-Platform`、`Weareint-Path` 三个头；后两个默认 `MOM_WEB` / 工作台路径，可按环境覆盖。
- `types` 默认 `[0, 2, 3, 4]`；`type` 是兼容旧配置的单类型回退值。
- 面板入口 `/panel`，宿主通过 `/api/panels` 加载。

## 本地校验

```bash
node --test tests/witops-plugins.test.js
node --test plugins/witops-core/test/index.test.js \
  plugins/witops-core/test/detail-routes.test.js \
  plugins/witops-core/test/sanitize-html.test.js
```

## 零配置

`plugin.json` 的 `config` 为空：`repositoryId` 缺省时取 `trellis.projects` 的第一个关联项目，
账号密码通过 `accounts-core` 的 `accounts.credentials` 解析；桌面宿主下任务直接写入本地
`.trellis/tasks/**`，再由 Rust `TaskSync` 上行同步。

桌面宿主 `GET /session` 在无 session 时会用统一账号自动登录一次；用户在面板显式退出后，
本次宿主进程不再自动登录，重启宿主后恢复。


## 登录与会话

- 会话由本机宿主持有，按 `userId + systemId + account` 存储；`witops-core` 的 `plugin.json` 声明 `systemId: witops`。
  多个 plugin-host 实例（4401/4403）共享同一份会话，不再互相吊销。
- 平台把会话踢掉时（`401 connection-lost`），面板显示「连接已断开，可用统一账号重连」；
  「用统一账号重连」只发一次 `POST /session {auto:true}`，5 分钟内重复点击返回 429。
- 重连会结束该账号在 WitOps 网页的会话——平台单账号单会话，没有静默续期；因此必须用户显式确认。
- 显式退出后记录 `loggedOutAt`，面板要求手输账号密码，不再自动登录。
