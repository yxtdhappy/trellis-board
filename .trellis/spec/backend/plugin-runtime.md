# 插件运行时（`packages/server/plugins/`）

适用：所有插件宿主代码与 `plugins/<id>/` 下的插件实现。设计依据见
[.trellis/tasks/11-04-plugin-architecture/prd.md](../../../.trellis/tasks/11-04-plugin-architecture/prd.md)。

> **演进边界（2026-12-07）**：插件是 client 角色下的全能力能力单元，只随桌面 EXE 或独立 `plugin-host/host.mjs` 运行；Team 服务端插件宿主已删除，`ctx.mode`、`teamMode`、Team 白名单不再存在；本机 `plugin-host` 仍保留 `TRELLIS_PLUGINS_DISABLED=1` 作为故障开关。插件 store 为单用户全局 store，secrets 始终可用；新插件与插件改造遵循「`plugin.json` 极简化、除账号凭据外启用即用」原则。

## 1. 进程与协议

- 插件是**独立子进程**，通过 stdin/stdout 交换 **NDJSON**（一行一个 JSON-RPC 2.0 消息），stderr 只写日志。
- 单帧上限 1 MiB；超限由 `createFrameDecoder` 丢弃并计数，宿主侧返回 `1003`。
- 握手：宿主 `initialize {apiVersion, hostVersion, config}` → 插件返回 `{apiVersion, id, name, version, capabilities}`；回包与 `plugin.json` 不一致时按 `1008` 处理。
- 宿主→插件默认超时：`initialize` 10s、`http/request` 30s、`event/dispatch` 10s、`plugin/status` 5s、`shutdown` 5s；可用配置 `timeoutOverrides` 覆盖。
- 应用错误码 `1001`~`1008` 放在 `error.data.code`；标准 JSON-RPC 码保持负数。未知方法必须返回 `-32601`。

### 1.1 目录分层与入口

`plugins/<id>/` 按职责分层，入口保持薄；完整命名与目录约定见 `plugins/README.md`。

```text
plugins/<id>/
  plugin.json
  index.js                 # 只创建 runtime、注册路由/能力、转发事件
  server/
    config.js              # 默认值与配置归一化
    http.js                # 可选的响应/错误封装
    services/<domain>.js   # 业务逻辑与状态
    routes/index.js        # HTTP 映射，不放业务逻辑
    routes/panel.js        # 面板 HTML 与 panelAssets 白名单
    capabilities.js        # 能力方法映射（复杂插件）
  panel/
    index.html, app.css, app.js
    core/                  # state / bridge / dom / format 等无视图逻辑
    views/                 # 每个页面/区域一个文件
    dialogs/               # 每个弹窗一个文件
  test/                    # 与 server/ 结构镜像，另有 panel-assets.test.js
```

- 路由文件只做参数校验与响应；跨路由复用的业务状态放 `server/services/`，不得在路由之间互相 import。
- 面板仍是 classic script，不使用 ES module、构建步骤或第三方框架；脚本之间通过显式全局命名空间共享，加载顺序由 `panel/index.html` 固定。
- 面板新增资源必须登记到 `server/routes/panel.js` 的 `panelAssets` 白名单；资源只从 `panel/` 目录读取，漏登记会得到 404。
- 文件规模上限：`index.js`/`panel/app.js` ≤150 行，路由 ≤250 行，service ≤400 行，view ≤300 行；超过时继续按领域拆分，而不是把逻辑塞回入口。
- 小型插件（<300 行、<5 条路由、<3 个 view）可以保持扁平；达到任一阈值再迁移到标准目录。
- 移动文件后同步修正相对 import（从插件根模块引用时通常需要 `../../`）和 `test/` 路径；不要留下兼容 re-export 双入口。

## 2. 清单与版本

`plugins/<id>/plugin.json` 是加载与握手的唯一依据：

```json
{
  "id": "example",
  "name": "example",
  "version": "1.0.0",
  "apiVersion": 1,
  "engines": { "board": ">=0.2.0" },
  "permissions": ["tasks:read", "store"],
  "http": { "rootPaths": ["/example"], "openPaths": [] }
}
```

- 校验顺序：`invalid-manifest` → `id-mismatch` → `invalid-version` → `1006`（apiVersion 不等）→
  `board-too-old` / `board-too-new` → `pinned-mismatch`（配置用 `version` 钉住）。
- `engines.board` 只支持 `>=`、`<=`、`>`、`<`、`^`、`~`、精确版本、`*` 与空格 AND；不支持 `||` 和区间连字符。
- 升级/降级按 `plugin_state.__manifest.version` 比较并写审计；降级额外告警。
- `HOST_API_VERSION` 是协议版本，与 `SCAN_SCHEMA_VERSION`、`package.json` 版本无关。

### 2.1 命名约定

- 目录名与 `id` 必须一致，使用 `<领域>-<能力>` 的 kebab-case；`plugins/` 下的插件都属于 Trellis Board，
  不加 `trellis-board-` 前缀。
- `name` 是展示名（中文或产品名），不能与 `id` 相同；`description` 必填，说明插件职责。
- 同一领域的能力使用同一前缀，例如 `witops-core`、`witops-intake`、`witops-workbench`。

## 3. 生命周期与稳定性

- 崩溃重启指数退避：1s、2s、4s、8s、16s，上限 60s；10 分钟内 5 次则自动 `disabled`。
- 健康检查 30s 一次，连续 3 次失败按崩溃处理；手动 `start` 清空重启计数并允许恢复。
- 根路径冲突或占用核心前缀（`/`、`/api`）的插件直接 `blocked`，不 spawn。
- 停插件顺序：`shutdown` → 3s 等待 → `terminateTree`（`packages/server/team/process.js`）。

### 3.1 服务端插件边界

- Team 服务端不创建插件宿主、不扫描插件目录、不启动插件子进程，也没有白名单/关闭开关。
- `GET /api/panels` 返回 `{ panels: [] }`；`GET /api/plugins` 返回 `{ disabled: true, plugins: [] }`；
  其余 `/api/plugins/:id/*` 与 `/api/events` 返回 `404 PLUGIN_DISABLED`。
- `/api/runtime` 的 `features.pluginsEnabled` 恒为 `false`；网页端据此隐藏顶栏插件入口、跳过
  `/api/panels` 拉取，管理页隐藏「插件」Tab。
- 插件只在本机 `plugin-host` 运行；`witops-core` 的读缓存按本机 actor 的 `userId` 分区。

### 3.2 桌面本机插件宿主

- 桌面 EXE 不依赖 Team 服务端插件机制；`packages/desktop/plugin-host/host.mjs` 复用
  `createPluginRuntime()`，只监听 `127.0.0.1:0`，管理接口用随机 bearer token，面板路径带随机 secret。
- 懒启动：`desktop_plugins_list` / `desktop_plugin_panels` 先合并 `plugins.json`；没有任何
  `enabled` 插件时直接返回，不解析 Node、不创建子进程。停用最后一个插件或退出托盘时回收进程树。
- 隔离目录：`%LOCALAPPDATA%/TrellisBoard/data/desktop-plugins/<serverHash>/<userId>/`；`plugins.json`
  保存 enabled/sort/config，`secrets.dpapi` 使用 Windows DPAPI（CurrentUser）绑定当前账号，
  由私有父子进程管道读写，保存操作在加密原子落盘后才成功；不依赖临时 `secrets.json`。
  详见 [桌面插件凭据持久化](../desktop/tauri-commands/plugin-secrets-persistence.md)。
- 内置资源由 `src-tauri/build.rs` 在编译期嵌入 EXE，`plugin_host::assets::ensure_runtime` 按
  `版本 + 内容戳` 释放到 `%LOCALAPPDATA%/TrellisBoard/runtime/plugins/`，保持绿色包单 EXE。
- 用户覆盖目录 `%LOCALAPPDATA%/TrellisBoard/plugins/<id>/` 需同时存在 `index.js` 与 `plugin.json`，
  否则回退 EXE 内置实现。
- 7 个 IPC 命令（`desktop_plugins_list`、`desktop_plugin_set_enabled/reorder/logs/panels/request/asset`）
  全部经 `ensure_board_caller` 校验当前 WebView 与登录 Board 同源；只有 `isTauri` 页面渲染「本机插件」。
- 面板 iframe 使用 loopback URL；宿主把 HTML 内 `/api/plugins/` 重写为 `/s/<secret>/`，并同源代理
  `/plugin-ui/*` 静态资源。服务端 CSP 因此放行 `frame-src` 与 `connect-src` 的 `127.0.0.1` / `localhost`。
- 当前登录账号的 approved、非只读、非待移除 `localAssociations` 会作为 `trellis.projects` 注入宿主；
  插件读写本地 `.trellis/tasks/**` 后仍由 Rust `TaskSync` 负责上行同步。

### 3.2.1 Agent API 审计

- Rust 只为当前 Agent 设备生成 `<scope>/audit-upload.json`，内容包含 Board 基址和设备凭据；宿主启动时同步读入内存并立即删除，Rust ready 后兜底删除。凭据不得进入 argv 或日志。
- Agent API 的 HTTP `202` 表示可恢复 pending，顶层必须返回 `ok=false`、`pending=true` 和真实 `operation.stage`；只有 `operation.ok=true` 代表创建、流程、核验与 Trellis 关联全部完成。
- 宿主为 `/agent/*` 请求生成白名单摘要并写入 `<dataDir>/agent-audit-queue.jsonl`；stage 依次取 `operation.stage`、`detail.stage`、响应头/顶层 stage，成功读取不得误记为 pending，只有 202 或明确恢复阶段记为 pending。队列上限 10,000 条或 10 MiB，溢出优先保留 `/agent/create`、`/agent/link` 的失败记录。
- 上传使用 `Authorization: Bearer <Agent 设备凭据>`，不阻塞业务响应；2xx 后按 requestId ack，401/403 等不可重试 4xx 进入 blocked，429、网络与 5xx 保留并退避；超过 30 天的本地摘要在上传前丢弃。队列写盘失败只降级审计并继续返回业务结果。`/internal/health` 与 `/agent/status` 暴露 `{state, backlog, lastAttemptAt, lastSuccessAt, lastErrorCode}`。
- Team Board `POST /api/agent/witops-audit` 必须复用 `agentService.authenticate()`，每个设备每分钟最多 30 次上传；只接收 requestId、插件版本、端点、kind/stage/result、HTTP/平台码、耗时、需求号、T/B 编号和幂等键前缀，不接收正文或凭据。
- 数据库 schema v20 为 `audit_event(action='witops_agent_api_call', correlation_id)` 建部分唯一索引；管理员审计接口可按 requestId 查询。每日只清理该 action 且早于 30 天的记录。

### 3.3 内置插件零配置

- 六个内置插件的 `plugin.json` 只保留 `id/name/version/apiVersion/targets/permissions/panels/provides`
  等身份与能力字段，`config` 固定为 `{}`；`targets: ["desktop"]` 声明主线目标。
- 技术参数一律下沉为代码 `DEFAULTS`，允许 `config` 覆盖但不再要求必填：
  - `ctx.paths.dataDir` = `<dataDir>/plugin-data/<pluginId>`，由 supervisor 在 `initialize` 下发；
  - `trellis.projects` 返回 `branch` 与 `developerId`（读 `<repo>/.trellis/.developer`），供插件推导 cwd/负责人；
  - `scenario-copilot` 自动探测 `MOM_SCENARIO_ROOT`、项目内 `packages/scenario-copilot` 或
    `node_modules/@mom-cli/scenario-copilot`，工作区取关联项目，outlines 落 `<项目>/.trellis/scenario-outlines`；
  - `acp-dispatch` 未配置 `command` 时按 `PATH`/`PATHEXT` 自动发现 `opencode`/`codex`/`claude` 等 CLI；零配置发现 `opencode` 时，`dispatch.js` 与 `generic-dispatch.js` 统一复用 `resolveCommandArgs` 自动附加 `['acp']` 参数（显式配置 `args` 或自定义命令保持原样）；
  - `a2a-intake` 首次启动生成 24 字节本地 Token 并存入 `ctx.store`，`/a2a` 由插件自身校验 Bearer；
    桌面宿主在 loopback 根路径暴露 `/a2a` 与 well-known 卡片，卡片地址由 `x-trellis-base` 推导。


## 4. 存储与命名空间

- **插件一律不碰 SQLite**，只能通过 SDK 的 `ctx.store`；宿主按 `<pluginId>:<key>` 隔离。
- 宿主表：`plugin_state`、`plugin_run`、`plugin_audit`。
- 运行记录只能通过 `ctx.runs.start/progress/finish/list` 写；`runId` 固定为 `<pluginId>:<taskKey>:<attempt>`，
  同一插件同一任务最多一条活动 run（部分唯一索引 `plugin_run_active_task`）。
- 插件 HTTP 命名空间是 `/api/plugins/<id>/*`；`/api/plugins/<id>/{start,stop,logs,runs,audit,sort}` 属于宿主，
  插件不得注册同名路由（例如运行历史用 `/executions`）。
- `http.rootPaths` 走宿主根路径转发，默认要求 `Authorization: Bearer <plugin.config.token>`；
  缺少 token 返回 `401`，token 不符返回 `403`。`http.openPaths` 中的路径免 token（只放只读发现类接口）。

## 5. 任务写入

- 插件写任务只能走 `ctx.tasks.create/assign/setStage/updateMeta`；宿主复用 `packages/server/actions.js` 与 `packages/server/metadata.js`。
- `ctx.tasks.updateMeta` 只合并 `task.json.meta`，键白名单为 `witops` / `external` / `agent`，其它键抛 `TASK_REJECTED`；`meta.witops` 按对象合并，已存在的平台身份字段冲突时拒绝覆盖；`meta.witops: null` 表示删除该键（手动解除关联用）；`meta.external` 必须是 `[{ namespace, ref }]`（平台只校验形状，不解释语义），由宿主原子替换 `task.json`。
- `ctx.tasks.search({ repositoryId, query, includeArchived, limit })` 查 `sync_task_index`，可覆盖已归档任务；返回 `taskUid` / `taskKey` / `title` / `status` / `archived`，`taskUid` 从 `sync_archive_file` 或 `sync_task_space_file` 的 `task.json` 解析（`uid || id`）。
- `ctx.external.claim` 支持 `archived`，写入 `task_external_ref.archived`；同一 `task_key` 的旧 slug 行会被改写为新 `taskUid`。
- `taskKey` 形如 `<repositoryId>::<relativeDir>`；`relativeDir` 形如 `11-04-<slug>`。
  `ctx.tasks.list` 的前缀是仓库 id，`ctx.tasks.search` 的前缀是索引里的项目名，两者可能不同；
  跨来源合并时用 `taskUid` 去重，不要假设 `taskKey` 前缀一致。`ctx.tasks.get({ taskKey })`
  同时接受仓库 id 与仓库名称。
- 文件写入必须走原子替换；`task/create` 的 `extraFiles` 只允许任务目录内的相对路径。
- 事件：宿主发布 `scan.completed`、`task.assigned`、`task.stage.changed`、`task.meta.changed`；`event/emit` 会回送到所有订阅者。

### 5.1 Agent skill 分发

- `ctx.agentSkills.reconcile({skill, files})` 只允许声明 `agent-skills:write` 的插件调用。
- 该能力只服务桌面本机插件；team 模式必须拒绝，不能借团队插件写服务端工作区。
- 宿主用共享映射 `TRELLIS_AGENT_SKILL_TARGETS` 安装到 Claude Code、Codex、OpenCode、Pi、OMP、Antigravity、DSH 的实际 Agent 根；
  Codex/Pi/DSH 共享 `.agents/skills`，DSH 额外写 `.dsh/skills`。
- 每个受管 skill 目录用 `.witops-managed.json` 保存插件、版本和文件哈希。目录无 marker、marker 非法、
  provider 不一致或用户修改过受管文件时必须返回 conflict，不能覆盖。
- 写入必须拒绝绝对路径、`..`、Windows ADS/冒号、符号链接和越界目标；单文件、文件数、总大小都有上限。
- 仓库列表变化发布 `repositories.changed`。插件可在启动、仓库事件和定时器上做幂等 reconcile；停用插件期间不得写项目文件。
- 插件停止时必须先停止新 reconcile 并取消排队任务；宿主侧的 reconcile 在仓库、文件和 marker 写入前检查插件停止状态，不得在停用后继续产生 late write。

## 6. 配置与敏感信息

- 插件配置目录中的 `plugins.json` 只放路径、开关与运行参数；敏感值优先用 `secret:scope/key` 引用
  同目录的 `plugins.secrets.json`，也支持 `env:NAME`。
- 插件配置目录默认是 `<TrellisBoard>/plugins`（Linux `${XDG_DATA_HOME:-~/.local/share}/TrellisBoard/plugins`、
  macOS `~/Library/Application Support/TrellisBoard/plugins`、Windows `%LOCALAPPDATA%\TrellisBoard\plugins`），
  可用 `TRELLIS_BOARD_PLUGINS_DIR` 覆盖；带 `TRELLIS_BOARD_DATA_DIR` 时退化为 `<数据目录>/plugins`。
  目录内固定为 `plugins.json`、`plugins.secrets.json`、`plugins.secrets.key` 与 `logs/<id>.log`。
- 插件入口解析：绝对路径原样使用；约定路径 `./plugins/<id>/<sub>` 先找 `<pluginsDir>/<id>/<sub>`，
  不存在再回退到安装目录 `appDir`，用于在不改安装目录的前提下覆盖或新增私有插件。
- `plugins.json` 的每个插件条目额外支持 `sort`（数字，可省略）：它同时决定 `/api/plugins` 里插件的顺序
  与 `/api/panels` 里面板的位置，优先于清单的 `panels[].order`；没设置 `sort` 的插件保持文件顺序排在后面，
  面板按清单顺序。同 `sort` 值再按 `panels[].order`、标题排序。
- 插件页用拖动排序，服务端 `POST /api/plugins/order`（`{"ids": [...]}`，必须覆盖全部插件）把
  `plugins.json` 的 `plugins` 数组按新顺序重排，并依次写入 `sort = 10/20/30…`；单条改值仍可用
  `POST /api/plugins/<id>/sort`（`{"sort": 5}` / `{"sort": null}` 清除）。两者都只改配置文件的对应行、
  原子替换，不重启插件。
- secrets 文件默认与 `plugins.json` 同目录，可用 `TRELLIS_BOARD_SECRETS_FILE` 覆盖；格式为
  `{"version": 1, "refs": {"scope/key": "value"}}`，refs key 必须是 `scope/key`，值必须是非空字符串。
- POSIX 下 secrets 文件必须是 `0600`；group/other 可读时直接拒绝加载，错误只报文件名与权限，不回显内容。
- 缺失 `secret:` 或 `env:` 时插件标记 `missing-secret`，不 spawn；错误只报 key/变量名，不报值。
- 明文敏感字段允许加载但写启动告警；`describe()` 的 `config` 只回显 `***`，`credentials.source`
  标 `secret` / `env` / `inline` / `mixed` / `none`。
- 不提供 secrets 写入 API/CLI/UI；手动编辑后重启生效。热重载与 OS keychain 暂不做。
- 同 UID 的进程仍可读该文件，文件权限只防其他用户；备份运行数据目录会包含密钥。

### 6.1 跨插件凭据共享

- 宿主 secret 按插件隔离（`requirePluginSecretKey` 只允许 `<pluginId>/...`），所以「多个插件共用同一套内网账号」
  不能靠共享 secret，只能靠 capability。
- 标准做法：`accounts-core` 持有账号与密码，提供 capability `accounts.credentials`
  （`accounts.list` / `systems.list` / `credential.resolve`）；消费方在 manifest 声明
  `"permissions": ["capabilities:call"]` 与 `requires: [{ "name": "accounts.credentials" }]`。
- 消费方配置统一用 `credentialSource`（`auto` / `accounts` / `local`）与 `accountSystemId`；
  解析失败时 `auto` 静默回退到插件本地配置（`config` + 插件自己的 secret），失败原因通过状态接口暴露。
- 面板复用 `accounts-core/panel/widget/credentials-widget.js`，只调用宿主插件自己的 `GET /credentials`，
  密码永不出现在任何 HTTP 响应里；`credential.resolve` 是唯一明文出口，且只走插件进程间 RPC。
- 变更通知：`accounts-core` 每次变更发布公开事件 `accounts-core/changed`（需 `events:publish`），
  消费方声明 `events` 权限后 `ctx.events.on('accounts-core/changed', ...)` 重算凭据，
  不需要重启插件；重算时先算完再一次性提交，避免事件回包期间状态短暂变空。
- 凭据有效性由消费方验证（登录目标系统时才知道对错），账号簿不做校验。

## 7. 测试约定

- 宿主侧测试用 `packages/test-support/plugin-runtime.js` 建临时 workspace + 真实 SQLite，不 mock store。
- 插件协议用 `packages/test-support/fixtures/plugins/*` 的假插件；ACP 用 `plugins/acp-dispatch/test/fixtures/fake-agent.js`。
- 插件清单/握手与面板资源测试统一使用 `packages/test-support/plugin-manifest.js`：
  `readPluginManifest()` / `assertPluginManifest()` / `assertManifestCapability()` 校验清单，
  `startPluginTestContext()` 启动真实插件并返回 `{harness,http,state,manifest,plugin,panels,getJson,getText,cleanup}`；
  不要在单个插件里复制同一套 manifest/handshake 断言。
- 跨插件 capability 的消费方用插件目录内的 `test/fixtures/<name>-caller/` 假插件（如
  `plugins/accounts-core/test/fixtures/accounts-caller/`、`plugins/jenkins-ops/test/fixtures/jenkins-caller/`）。
- `packages/server/test/plugin-real-task.test.js` 跑真实 `.trellis/scripts/task.py`，验证宿主任务 façade 与脚本参数兼容。
- 插件任务的宿主调用统一走 `packages/server/python.js` 的 `runPythonScript`：候选顺序为
  `TRELLIS_PYTHON` → PATH 可执行文件 → Windows 常见安装目录 → `py -3`；spawn 失败
  （`ENOENT` / `EACCES` / `EPERM` / `EFTYPE`）继续下一个候选，脚本退出码非 0 不重试。全部失败抛
  `PYTHON_UNAVAILABLE = 1011`；插件下发失败的逐项结果保留该 `code`，面板据此回到运行环境门。
  `packages/server/test/plugin-real-task.test.js` 有「坏解释器回退」用例，覆盖真实 task.py。
- 解析器执行的所有子进程探测（包括 `py -3 -c` 反解）必须与最终 spawn 使用同一份注入 `env`；
  只给最终 spawn 传 `env`、却让探测回落到 `process.env` 会破坏环境隔离，并可能误用宿主 Python。
- 断言插件状态要等“终态”，不要只等 `status`（重启期间状态可能仍是 `running`）。

### 7.1 面板在 sandbox iframe 里

面板由 `packages/web/src/features/plugins/PluginPanel.tsx:234` 以
`sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"` 嵌入，
没有 `allow-same-origin`、`allow-modals`：

- 面板脚本里 `window.confirm()` / `alert()` / `prompt()` 被浏览器静默忽略，`confirm()` 直接返回 `false`。
  需要二次确认时用 `TrellisUI.confirm()`（宿主提供），或面板内自己的 `<dialog>`。
- 宿主不能 `iframe.contentDocument` 读面板 DOM；面板也不能读宿主 `window.parent.document`
  （跨源，`contentDocument` 恒为 `null`）。但 Playwright 可以 `page.frames()` 找到 iframe 后
  `frame.evaluate()` 进去断言；找 frame 用 URL 里的 `/local-plugin/` 前缀，宿主的 URL 重写会把
  `/api/plugins/<id>/panel` 换成 `/<prefix>/s/<secret>/<id>/panel`，按 `/api/plugins/` 匹配会找不到。
- 面板要新开浏览器的外链依赖 `allow-popups`：`<a target="_blank">` 能打开新标签，但脚本里
  `window.open` 之外的自定义弹窗仍受 `allow-modals` 缺失限制。
- 所有请求走 postMessage 桥：`{ type: 'trellis:request', id, method, path, body }` →
  `fetch('/api/plugins/<pluginId>' + path)`，插件面板只能访问自己的命名空间。

### 7.2 面板 UI 组件库（宿主 `/plugin-ui/v1/`）

面板跑在 `sandbox` iframe 里，不能读宿主 DOM、不能用宿主 React 组件，之前每个面板各写一套按钮/表格/下拉框，
配色也有 3 套色板。现在由宿主统一提供 v1 组件库，**不属于任何插件**（插件禁用/目录重构都不影响）：

| 文件 | 作用 |
| --- | --- |
| `packages/server/plugin-ui/v1/tokens.css` | 设计令牌 `--tb-*`，兜底值与宿主 `packages/web/src/index.css` 一致 |
| `packages/server/plugin-ui/v1/base.css` | reset、字体、焦点环、`.tb-muted/.tb-small/.tb-row/.tb-grow` |
| `packages/server/plugin-ui/v1/ui.css` | `.tb-btn/.tb-input/.tb-table/.tb-field/.tb-chip/.tb-dialog/.tb-toast` 等类 |
| `packages/server/plugin-ui/v1/bridge.js` | postMessage 桥：`TrellisBridge.create()` → `get/post/delete/request`、`onEvent`、`ready` |
| `packages/server/plugin-ui/v1/ui.js` | 组件工厂：`button/toolbar/field/chip/empty/toast/confirm/table`、`el()`、`<tb-dialog>` |
| `packages/server/plugin-ui/v1/combo.js\|css` | 可搜索下拉框 `TrellisCombo.create()` + `<tb-combo>` 元素 |
| `packages/server/plugin-ui/v1/demo.html` | 全组件的可视展柜（含明暗主题切换），改组件后先看这里 |

面板标准引法：

```html
<link rel="stylesheet" href="/plugin-ui/v1/tokens.css" />
<link rel="stylesheet" href="/plugin-ui/v1/base.css" />
<link rel="stylesheet" href="/plugin-ui/v1/ui.css" />
<link rel="stylesheet" href="/plugin-ui/v1/combo.css" />
<script src="/plugin-ui/v1/bridge.js"></script>
<script src="/plugin-ui/v1/combo.js"></script>
<script src="/plugin-ui/v1/ui.js"></script>
```

```js
const bridge = window.TrellisBridge.create()
const { button, table, field, chip, confirm, toast, el } = window.TrellisUI
const rows = table({ columns: [{ title: '账号', key: 'username' }] })
rows.render(await bridge.get('/accounts').then((p) => p.accounts))
```

约定：

- **颜色只用令牌**：面板 CSS 不写十六进制/`oklch`，一律 `var(--tb-bg|card|fg|border|accent|muted|danger|ok|warn|radius)`。
  宿主在 `trellis:init` 里下发白名单计算值（`PluginPanel.tsx` 的 `PANEL_TOKEN_NAMES`），`bridge.js` 写到 `:root`，
  所以宿主换主题/配色面板自动跟随。**不要**自己定义 `--bg/--fg/--accent` 那一套。
- **形态按数据流选**：`table/field/button/toolbar/chip/toast/confirm` 用工厂函数（light DOM，要拿节点/合事件）；
  `combo`/`dialog` 用 custom element（打开状态、焦点、浮层属于组件内部）。
- **v1 只增不改**：破坏性改动开 `v2`，面板按需切版本；不要改已发布行为。
- `TrellisUI.el()` 的属性处理与 `combo.js` 一致（`class/text/dataset/on*`），没有 `innerHTML` 入口。
  子节点传数组会递归展开（`table` 的操作列常这样返回多个按钮），不要把按钮数组直接拼成字符串。
- **组合控件只画一圈边框**：`combo` 的输入框与展开按钮都不带自己的 border/圆角，边框和
  `:focus-within` 的焦点环由外层 `.combo` 承担（`border-color: accent` + `box-shadow: 0 0 0 2px` 22% 透明，
  与 `.tb-input:focus` 一致）。这样组合内外圆角统一，也不会出现「边框 + 1px 空隙 + 焦点环」的双层边。
- `/plugin-ui/*` 由 `packages/server/index.js` 的 `servePluginUi` 映射到 `packages/server/plugin-ui/`；
  不要把通用 UI 放进某个插件的 `panel/widget/`（会形成隐式跨插件依赖，插件目录只管自己的东西）。
- 仓库内面板（accounts-core / acp-dispatch / jenkins-ops / scenario-copilot / witops-core）已统一用 v1：
  页面只引 `tokens/base/ui/combo` 与 `bridge/ui/combo` 脚本，`panel/app.css` 只保留本面板布局，
  不再定义颜色变量、按钮、表格、对话框、提示条这些通用样式。新面板照此写，不要回退成自带一份。

### 7.3 第三方富文本（平台描述/评论）的渲染契约

`innerHTML` 只允许写死常量。平台返回的 HTML（任务描述、需求描述、评论）必须先解析成节点树、
按白名单重建 DOM：

- 预览实现：`plugins/witops-core/panel/sanitize-html.js`（零依赖经典脚本，
  `parseSafeHtml()` → `{type:'text'|'element',tag,attrs,children}`，`toFragment(doc,tree)` 逐节点
  `createElement/createTextNode`）。标签/属性白名单、URL 协议白名单、`script/style/iframe` 连同内容丢弃，
  未知标签拆壳，`img` 无可用 `src` 整节点丢弃。
- 样式不走平台 HTML（丢弃 `style` 与 `class`，仅保留 `code.language-*`），只用 `--tb-*` 令牌排版。
- `sandbox` 不允许放宽到 `allow-same-origin`，也不要为了渲染富文本引入 `dangerouslySetInnerHTML` 或第三方
  sanitizer 依赖——白名单解析器是纯字符串处理，可直接用 `node:test` 覆盖（见
  `plugins/witops-core/test/sanitize-html.test.js`）。
- 面板新增静态资源必须登记到插件的 `panelAssets` 白名单表（例如
  `plugins/witops-core/server/routes/panel.js`），`asset()` 只读 `panel/` 目录内的固定文件名；
  漏登记会得到 404 而不是静默加载失败。面板冒烟测试应逐个请求 `/panel`、`app.js`、`app.css`
  及 `panelAssets` 中的每个脚本，断言 200 且响应非空。

### 5.1 命名边界

- 插件提交 `slug` 候选；宿主负责 trim、保留大小写、`TASK_SLUG_PATTERN` 校验、`MM-DD-` 日期前缀、目录冲突检查和 `taskKey` 生成。
- 宿主不内置平台编号规则（T/R/B/W 等）。这类语义属于插件域：插件优先使用平台返回的 `code`，缺失时使用自己的回退规则。
- 需要从标题生成 slug 时，插件自己生成候选；宿主不提供额外的命名 RPC，避免把平台语义带进核心。
- `task/create` 返回 `relativeDir` 和 `taskKey`，插件应使用返回值，不要自行拼接日期或目录名。

## 8. 插件能力清单

| 能力 | 入口 | 权限 | 边界 |
| --- | --- | --- | --- |
| 生命周期 | `onStart` / `onStop` | 无 | 宿主启动/停止子进程；`onStop` 必须释放资源 |
| 任务读取 | `ctx.tasks.get` / `ctx.tasks.list` | `tasks:read`（跨仓库另需 `tasks:read:all`） | `list` 必须带 `repositoryId`；跨仓库要显式 `scope: 'all'`，宿主写 `task_list_all` 审计 |
| 任务写入 | `ctx.tasks.create` / `assign` / `setStage` / `updateMeta` | `tasks:write` | `create` 接受 slug 候选，最终命名由宿主决定；`updateMeta` 冲突不覆盖 |
| Agent skill | `ctx.agentSkills.reconcile` | `agent-skills:write` | 只写已存在 Agent 根下的受管 skill；用户修改冲突不覆盖 |
| 外部关联 | `ctx.external.find` / `list` / `claim` / `release` / `unbind` / `repoint` | `external:read` / `external:write`，且命名空间必须在 manifest 的 `externalNamespaces` 中声明 | 平台只存不透明 `(namespace, ref)`；越界命名空间抛 `PERMISSION_DENIED(1001)`；冲突抛 `EXTERNAL_REF_CONFLICT(1014)` 且带 `details.holder`；能力不可用抛 `EXTERNAL_UNAVAILABLE(1012)` |
| 运行记录 | `ctx.runs.start` / `progress` / `finish` / `list` | `runs:write` / `runs:read` | 同一任务同一插件最多一条活动 run |
| 事件 | `ctx.events.on` / `emit` | `events` / `events:emit` | at-least-once；插件必须幂等 |
| 键值存储 | `ctx.store.get` / `set` / `delete` / `list` | `store` | 按插件隔离；值必须是 JSON；单插件配额 5MB / 1000 键，超限 `STORE_QUOTA_EXCEEDED(1011)` |
| HTTP | `ctx.http.route` / `public` | `http:route` | 命名空间 `/api/plugins/<id>`；根路径需声明 |
| 定时器 | `ctx.schedule.every` / `cancel` | `schedule` | 宿主重启后不自动恢复，插件在 `onStart` 重新注册 |
| 日志 | `ctx.log.*` | 无 | 写宿主日志；不得输出 token/密码 |
| 配置 | `ctx.config` | 无 | 只读；敏感值由宿主解析为 `secret:` / `env:` |

### 8.1 外部关联的能力契约

- `plugin.json` 必须声明 `externalNamespaces`（小写、可用 `.` `_` `@` `-`，最多 120 字符），并同时声明 `external:read`；写操作另需 `external:write`。
- 平台不解释 `ref` 语义，插件自己保证「同一业务对象映射到同一 ref」；`payload` 是展示快照（≤8KB），不是真源。
- 关联的唯一真源仍是 `task.json.meta.external = [{ namespace, ref, payload? }]`；服务端从同步内容派生 `task_external_ref`，派生只读通用字段，不解析 `meta.witops`。
- 认领失败（`EXTERNAL_REF_CONFLICT`、能力不可用）不得阻断插件主流程：应降级为「待同步/冲突」状态并在面板提示。
- 预占（`ttlSeconds`）用于「先占位再落盘」：`reserved` 超过 TTL 会被回收，`claim` 与 `release` 都要幂等。
| 清理 | `ctx.effect(dispose)` | 无 | 插件停止或崩溃时逆序执行 |
| 敏感信息 | `ctx.secrets` | 无 | 只读环境变量；不提供写入 API |

宿主能力是插件唯一稳定接口。插件不得直接读运行数据目录、`packages/server/` 或宿主数据库；需要新能力时先扩展本清单和 SDK，而不是在插件里绕过。

宿主核心 capability 与插件 capability 共用 `provides` / `requires` 模型。`trellis.repositories` 管理工作区；
`trellis.projects` 提供项目上下文（`list` / `get` / `current`，权限 `projects:read`），供插件按左侧选中的项目
解析 `repositoryId`、名称与路径；`trellis.capabilities` 提供能力目录与通用调用（`list` / `call`），调用方需要声明 `capabilities:invoke`
（应只授予受信任的桥接插件）。
插件不应把可选或私有插件名写进自己的 manifest 或代码；需要跨插件调用时，通过 `trellis.capabilities.call`
由运行时参数决定目标。

### 8.2 会话契约（第三方登录态）

- 会话按 **`userId + system + account`** 存储，`system` 来自 `plugin.json` 的 `systemId`（缺省退化为插件 id）。
  资源粒度必须与平台一致（WitOps 单账号单系统只有一个 token），不要按插件各存一份。
- 本机 `plugin-host` 默认把会话写入共享目录 `~/.config/trellis-board/plugin-sessions/`
  （每条一个 0600 文件，tmp+rename）；`TRELLIS_SHARED_SESSIONS_DIR` 覆盖，`TRELLIS_SHARED_SESSIONS=0`
  回退旧 `local-sessions.json`。多个实例（dev / client-web）共享后不再互相吊销。
- 宿主在转发插件响应时检测 `401/403 + detail.reason = 'connection-lost'`，标记 `invalidAt` 并广播公开事件
  `session/invalidated`；重连成功后广播 `session/renewed`。
- `GET /session` 是权威状态（`online`、`invalidReason`、`renewCooldownMs`），不得因存在旧 token 就报 `online:true`。
- `POST /session {auto:true}` 用统一账号重连：只做**单次**尝试，写 `renewAttemptAt` 后 5 分钟内再点返回 `429`；
  显式退出后 `loggedOutAt` 非空，重连返回 `409 logged-out`，必须手输密码。
- 会话 token 永不进入事件载荷、日志与能力返回值；核心能力 `sessions.status` / `sessions.invalidate`
  只暴露状态面（权限 `capabilities:call`），供插件上报失效或查询在线情况。
- 自动重连会结束该账号在 WitOps 网页的会话——这是平台单会话的必然代价，必须由用户在面板显式点击确认。

## 9. 常见陷阱

- **改 manifest 必须重启 server**：`plugin.json` 的 `version`、`provides`/`requires` 变更后，只 stop/start 插件不会重读清单，可能出现 `1008 插件握手版本与清单不一致`。停掉 server 进程后重新启动，再检查 `/api/plugins` 的 `version/status/lastError`。
- **`http/request` 默认 30s，插件侧改不了**：耗时操作（模型生成、批量回归）不要同步等待。立即返回 `202 {jobId}`，用 `GET ...?jobId=` 轮询；面板 bridge 显式设 `timeout: 300000`。
- **插件目录默认被忽略**：根 `.gitignore` 的 `plugins/*` 会忽略 `plugins/witops-workbench/**` 等本地插件。改完先 `git check-ignore -v <path>` 确认是否会进入提交；不会时需单独部署/同步。
