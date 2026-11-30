# Research: WitOps 跨子任务契约一致性

- Query: 审查 skill/CLI、客户端 loopback API、Trellis 关联和 Team Board 审计的跨层契约
- Scope: internal / code + task artifacts
- Date: 2026-11-30

## Scope

审查范围：

- `plugins/witops-core/agent-skill/witops-workitem/**`
- `plugins/witops-core/create-workitems.js`
- `packages/desktop/plugin-host/host.mjs`
- `packages/desktop/plugin-host/agent-audit.js`
- `packages/server/plugins/agent-skill-service.js`
- `packages/server/team/witops-agent-audit.js`
- `packages/server/plugins/task-service.js`
- 父任务及三个子任务的 PRD/design/implement/report

## Files Found

| File | Purpose |
| --- | --- |
| `plugins/witops-core/agent-skill/witops-workitem/SKILL.md` | 告诉 Agent 如何编排 status、preview、create、result、link；明确本地任务创建仍走现有 Trellis workflow。 |
| `plugins/witops-core/agent-skill/witops-workitem/scripts/witops-agent.mjs` | 唯一 CLI 传输层，负责 discovery、loopback 校验、requestId 和退出码。 |
| `plugins/witops-core/create-workitems.js` | 需求解析、payload 派生、幂等状态机、平台创建/流程/核验和 `ctx.tasks.updateMeta`。 |
| `packages/desktop/plugin-host/host.mjs` | `/agent/*` loopback 入口、Bearer/Host/Origin 校验、requestId 和审计摘要提取。 |
| `packages/desktop/plugin-host/agent-audit.js` | 脱敏 JSONL 队列、上传退避、本地 30 天裁剪和结果分类。 |
| `packages/server/plugins/agent-skill-service.js` | 7 Agent 技能根映射、受管 marker、哈希和冲突保护。 |
| `packages/server/team/witops-agent-audit.js` | Team Board 审计接收、字段校验和 requestId 幂等写入。 |
| `packages/server/plugins/task-service.js` | `<repositoryId>::<relativeDir>` 解析和 `meta.witops` 合并/冲突保护。 |
| `.trellis/tasks/11-30-witops-create-api/api-e2e-report.md` | 真实产品/项目任务和 Bug 的平台读回证据。 |
| `.trellis/tasks/11-30-witops-agent-skill/check-report.md` | Skill/CLI/资源打包复核结果。 |
| `.trellis/tasks/11-30-witops-agent-audit/check-report.md` | 审计队列、上传、保留和权限复核结果。 |

## Confirmed Blockers

### 1. 成功读取类调用在 Team Board 审计中被记成 `pending`

`host.mjs` 在响应没有 `operation` 包装时，把整个响应体当作 `operation` 传给
`classifyAuditResult`：

- `packages/desktop/plugin-host/host.mjs:659-674`

而 `classifyAuditResult` 对所有“非 `completed` 且非 `failed` 的 stage”返回
`pending`：

- `packages/desktop/plugin-host/agent-audit.js:61-75`

`/agent/status`、`/agent/requirement`、`/agent/preview` 和 catalog 的响应都带有
`stage=status`、`requirement_resolved`、`preview`、`catalog...`，因此这些成功的
读取请求会被记录为 `result=pending`。

我用当前模块直接调用验证过：

```json
{"status":"pending","requirement":"pending"}
```

这会让 Team Board 的“调用成功/失败/待处理”统计失真，也会让管理员误以为读取请求仍在处理中。
最小修复是只把真正的 operation 响应传入 `classifyAuditResult`，或只将明确的
`linkPending`、`verifyPending`、`saveUnknown`、`flowStartUnknown` 和 HTTP 202
分类为 `pending`；同时增加 `status/requirement/preview` 的成功审计回归。

### 2. 创建失败时丢失真实恢复阶段

`errorResponse` 使用调用方传入的路由阶段，而不是 `error.detail.stage`：

- `plugins/witops-core/create-workitems.js:588-607`

`runRoute` 也用响应体的 `stage` 或路由阶段写日志：

- `plugins/witops-core/create-workitems.js:734-767`

例如 `SAVE_UNKNOWN`、`FLOW_START_FAILED`、`VERIFY_PENDING` 的 `detail.stage`
分别是 `saveUnknown`、`flowStartFailed`、`verifyPending`，但返回体和插件日志仍是
`create`。真实 E2E 报告已经出现了这个现象：

- `.trellis/tasks/11-30-witops-create-api/api-e2e-report.md:24`

报告中的日志是 `stage=create / result=failed / VERIFY_PENDING`，而 `VERIFY_PENDING`
只出现在错误码/上游字段中，Team Board 无法按恢复阶段统计。

最小修复是统一取 `error.detail?.stage || stage` 作为响应头、响应体和插件日志的
stage，并为 `saveUnknown`、`flowStartFailed`、`verifyPending` 各加一条断言。

### 3. CLI 对本机 Agent token 失效的退出码与真实宿主契约不一致

真实宿主返回：

- `packages/desktop/plugin-host/host.mjs:583-588`
- code 为 `WITOPS_AGENT_TOKEN_INVALID`
- message 为 `Agent API token 无效`

但 CLI 的 `apiError` 只把包含“本机插件宿主/plugin host”的 401 归为 exit 3：

- `plugins/witops-core/agent-skill/witops-workitem/scripts/witops-agent.mjs:250-272`

因此 discovery 中的短期 token 失效时，CLI 会返回 exit 4（WitOps 未登录），而不是
exit 3（本机插件不可达/需要重启 Board）。现有 CLI 回归只模拟了
`未授权访问本机插件宿主`，没有覆盖真实 code/message：

- `plugins/witops-core/test/agent-cli.test.js:247-262`

Skill check report 声称这一问题已修复，但当前源码仍没有识别
`WITOPS_AGENT_TOKEN_INVALID`。最小修复是把该 code 和 `Agent API token 无效`
加入 local-host 判定，并让测试使用真实宿主错误体。

## Confirmed Integration Contract

### 发现与 API 鉴权

- `plugin-agent-api.json` 只暴露 loopback URL 和短期 token：
  `packages/desktop/plugin-host/host.mjs:460-488`
- CLI 只接受 loopback URL：
  `plugins/witops-core/agent-skill/witops-workitem/scripts/witops-agent.mjs:103-146`
- 宿主校验 Host、可选 Origin 和 Bearer token：
  `packages/desktop/plugin-host/host.mjs:420-453`、`565-590`
- 插件停止时发现文件收敛为 `plugins:{}`，宿主退出时删除：
  `packages/desktop/plugin-host/host.mjs:460-502`

这部分实现与设计一致。

### 需求、预检和创建

- Skill 命令和 API 路径一致：`/status`、`/requirement`、catalog、`/preview`、
  `/create`、`/operation`、`/link`：
  `plugins/witops-core/agent-skill/witops-workitem/references/api.md:49-63`
- `preview` 只读，`create` 需要 `confirm`、幂等键和 payload hash：
  `plugins/witops-core/agent-skill/witops-workitem/scripts/witops-agent.mjs:346-367`
- 插件重新计算 preview，并拒绝不同 payload/hash：
  `plugins/witops-core/create-workitems.js:1117-1170`
- 真实 E2E 已覆盖产品/项目任务、产品/项目 Bug、流程启动和详情回读：
  `.trellis/tasks/11-30-witops-create-api/api-e2e-report.md:20-57`

### Trellis 关联

Skill 使用：

```text
<repositoryId>::<task-directory-name>
```

`agentStatus` 从 `trellis.projects.list` 注入 repositoryId/path：

- `plugins/witops-core/index.js:862-878`

API 将该 key 传给 `ctx.tasks.updateMeta`：

- `plugins/witops-core/create-workitems.js:1028-1077`

宿主按同样的 `<projectId>::<relativeDir>` 解析：

- `packages/server/plugins/task-service.js:75-85`、`232-285`

因此 `repositoryId + taskDir` 与 `ctx.tasks.updateMeta` 的 taskKey 契约一致。
`meta.witops` 的平台身份字段有冲突保护，见
`packages/server/plugins/task-service.js:263-276`。

需要明确的边界：API 不创建本地 Trellis 任务，只写回已有任务。Skill 当前把本地
任务创建委托给现有 Trellis workflow：

- `plugins/witops-core/agent-skill/witops-workitem/SKILL.md:34`

如果用户要求“一次对话同时自动创建本地任务和平台任务”，实现层仍依赖 Agent
先执行 Trellis 创建步骤；这不是一个跨系统事务。当前恢复规则已说明本地任务创建
成功但平台失败时保留本地任务，平台成功但写回失败时使用 `linkPending`：

- `plugins/witops-core/agent-skill/witops-workitem/SKILL.md:121-128`

这符合现有 skill 方案，但不能把 API 描述成“自动创建本地 Trellis 任务”。

### Skill 初始化

- 目标映射与共享目录去重：
  `packages/shared/trellis-agent-tools.js:76-115`
- marker/hash、用户修改和 symlink 冲突保护：
  `packages/server/plugins/agent-skill-service.js:115-225`
- 启动、仓库变化和 5 分钟定时 reconcile：
  `plugins/witops-core/agent-skill-sync.js:69-97`
- 插件启动先执行一次，再注册事件/定时器：
  `plugins/witops-core/index.js:1552-1553`

已有客户在 Board 升级后，只要 `witops-core` 启动/重新启用，就会触发启动 reconcile；
仓库变化会立即触发，后新增的 Agent 目录由 5 分钟扫描补齐。插件停用期间不启动
定时器，重新启用后收敛。当前实现没有显式 stop/cancel in-flight reconcile，插件
停止边界存在一个小的竞态风险（见下）。

### 审计

- 宿主生成脱敏摘要、requestId 和队列：
  `packages/desktop/plugin-host/host.mjs:512-705`
- 队列离线持久化、重试、429/4xx 分支和 30 天本地裁剪：
  `packages/desktop/plugin-host/agent-audit.js:138-409`
- Team Board 设备鉴权、字段校验、requestId 幂等：
  `packages/server/team/witops-agent-audit.js:93-148`
- 只清理 WitOps action 的 30 天记录：
  `packages/server/team/witops-agent-audit-retention.js:6-51`
- 管理员按 requestId 查询：
  `packages/server/team/http/routes/admin.js:287-300`

本地 E2E 已证明在线落库、离线排队、重启补传和 30 天定向清理：
`.trellis/tasks/11-30-witops-agent-audit/api-e2e-report.md`。

## Risks / Not Found

1. **本地任务创建不是 API 原子能力。** 当前只支持关联已有 Trellis task。若产品
   口径要求“调用一次 CLI 就同时创建两边”，需要新增编排入口或明确 Agent 必须先
   完成 Trellis 创建；否则不同 Agent 的执行顺序可能不一致。

2. **审计 stage 语义仍未完全统一。** 除上面的 error stage 丢失外，成功读取请求
   的 result 分类错误会把 Team Board 统计带偏。建议把 stage 枚举和 result 分类
   抽成一个共享契约，并在 API、宿主和 Team Board 测试中使用同一组样例。

3. **`successfulResult` 对 202 仍写顶层 `ok:true`。**
   `plugins/witops-core/create-workitems.js:673-688` 会让只看顶层 `ok` 的消费者
   把 `linkPending` 当成功；当前 CLI 依赖 HTTP 202 正确得到 retryable，但跨 Agent
   调用方仍容易误判。应明确文档，或让顶层 `ok` 只代表 `completed`。

4. **登录过期在流程启动/详情核验阶段可能显示成可重试业务失败。**
   `verifyOperation` 捕获所有异常并返回 `verifyPending`：
   `plugins/witops-core/create-workitems.js:902-930`。
   `startFlow` 的 catch 也没有像 `save` 那样单独把 `authExpired` 映射为登录提示。
   用户可能看到“待核验/流程失败”，而不是“重新登录”。

5. **插件停止时的 reconcile 竞态。**
   `agent-skill-sync.js` 只有 `inFlight` Promise，没有停止取消标志；插件停用后
   已发出的 reconcile 仍可能完成一次写入。大概率只影响停用瞬间，但与“停用期间
   不修改技能”的语义不完全一致。

6. **首次安装的 bootstrap 边界。** 如果 `witops-core` 从未启用过，技能也不存在，
   Agent 无法通过技能提示用户启用插件；当前自动安装只能覆盖“插件曾启用或当前
   启用”的存量客户。需要产品 UI 或其他引导入口兜底。

7. **真实 7 Agent 活体加载未验证。** Skill check 只验证了 7 个根映射、共享根去重
   和安装行为；没有在每台 Agent 上实际重启并加载 skill。验证范围见
   `.trellis/tasks/11-30-witops-agent-skill/check-report.md:31-36`。

8. **Windows 临时凭据文件没有 POSIX `0600`。** 依赖当前用户数据目录和 ACL；
   Team Board 真实环境审计上传也尚未在本轮验证。见审计 check report 的
   `Findings (not fixed)`。

9. **项目模式 Bug 的预检提示已过期。** 真实 E2E 已通过产品/项目 Bug，但
   `plugins/witops-core/create-workitems.js:843-846` 仍对每个项目模式 Bug 返回
   “真实平台写入前仍需完成契约回归”。这会让 Agent 在已验证后继续提示用户阻塞。
   应在真实契约通过后移除该 warning，或将它改成基于明确 feature flag 的状态。

10. **审计设计中的 requestId UUID 约束已被实现放宽。** Design 写的是 UUID 格式：
    `.trellis/tasks/11-30-witops-agent-audit/design.md:126-130`，但实现接受
    `[A-Za-z0-9._:-]{8,128}`：
    `packages/desktop/plugin-host/agent-audit.js:13`、
    `packages/server/team/witops-agent-audit.js:11`。这是为了兼容 API 的既有
    `x-request-id` 契约，功能上合理，但需要把 design/report 和校验规则统一，
    避免后续实现误加 UUID-only 校验。

11. **Skill 安装是桌面客户端能力，不是 Team 服务端能力。** 插件 manifest 声明
    `targets:["desktop"]`，Team 模式的 `agent-skills/reconcile` 被明确拒绝：
    `plugins/witops-core/plugin.json:7`、
    `packages/server/plugins/supervisor.js:1236-1240`。如果“服务模式”指 Team
    Board 服务端进程，技能安装仍必须由用户桌面端 Board 的插件宿主完成；服务端
    只负责审计接收。

## Related Specs

- `.trellis/spec/backend/plugin-runtime.md:86-92`：Agent API、审计队列、Team Board
  接收和 v20 索引。
- `.trellis/spec/desktop/tauri-commands/index.md:589-601`：发现文件、Bearer 校验、
  单 exe 资源释放和审计状态。
- `.trellis/spec/backend/plugin-runtime.md:273-282`：任务写入、Agent skill reconcile
  和插件能力边界。

## Caveats / Not Found

- 未执行完整 `yarn test`、Cargo/Tauri 构建或真实 7 Agent 逐个加载。
- 没有发现 `repositoryId + taskDir` 与 `taskKey` 的字段不一致；该链路当前是对齐的。
- 没有发现额外 MCP 或浏览器依赖；当前链路确实是 skill + Node CLI + loopback HTTP。
- 审计真实 Team 环境上传未验证，只验证了本地 Team Board 链路。
