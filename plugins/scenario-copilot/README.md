# scenario-copilot

把 `@mom-cli/scenario-copilot` 接入 Trellis Board 的客户端插件：按 Trellis 任务或需求级测试对象，用测试大纲生成并执行 Playwright 场景，支持单次运行与批量回归，结果通过「自动化测试」面板查看。面板也能把需求描述直接交给 LLM 生成结构化大纲并保存到 `outlinesDir`。

面板有两个入口：

- **回归（curated）**：直接执行已配置的 curated spec，不生成 spec，结果按用例统计。
- **生成（实验态）**：按大纲让 Agent 或 CLI 生成/修复 spec 再执行，质量未达标时运行状态是 `experimental`。

生成有两个引擎（`engine` 配置 / 单次运行 `engine` 入参，默认 `agent-mcp`）：

| 引擎 | 行为 | 状态 |
| --- | --- | --- |
| `agent-mcp` | 经 `acp.dispatch` 拉起 Playwright Test Planner / Generator / Healer，注入 `playwright-test` MCP，逐 CASE（或按 AC 分组）生成并验收 | 默认值；`acp.dispatch` 未就绪且本地有 CLI 时自动回退 `legacy-cli` |
| `legacy-cli` | 直接 spawn mom-cli `pipeline`（离线盲生成整份 spec + normalizer 修补） | 已冻结兼容引擎（见 `mom-cli` 的 FROZEN 标注） |

## 命名

- 插件 id 与目录名都使用 `scenario-copilot`，不带 `trellis-board-` 前缀。`plugins/` 下的插件都属于 Trellis Board，前缀只会让 API 路径和配置重复。
- 如果后续独立发布 npm 包，包名使用 `trellis-board-plugin-scenario-copilot`；manifest `id` 仍保持 `scenario-copilot`，避免破坏已有 store、路由和配置。
- 同类插件按 `<领域>-<能力>` 命名，例如 `witops-intake`、`acp-dispatch`。

## 安装

1. 准备 scenario-copilot 源码并安装依赖，确认存在：

```text
<scenarioRoot>/dist/bin/scenario-copilot.js
```

2. 在插件配置目录的 `plugins.json`（默认 `<TrellisBoard>/plugins/plugins.json`）启用：

```json
{
  "id": "scenario-copilot",
  "module": "./plugins/scenario-copilot/index.js",
  "enabled": true,
  "config": {}
}
```

默认零配置：`scenarioRoot` 自动从 `MOM_SCENARIO_ROOT`、当前关联项目的 `packages/scenario-copilot` 或 `node_modules/@mom-cli/scenario-copilot` 探测；`workspaceDir` 取当前关联项目目录；`outlinesDir` 落在 `<workspaceDir>/.trellis/scenario-outlines`；`outputRoot` 与 `storageState` 落在 `ctx.paths.dataDir`。以下字段仍可按需覆盖。

## 配置

| 字段 | 说明 |
| --- | --- |
| `scenarioRoot` | 可选；scenario-copilot 包目录，必须包含 `dist/bin/scenario-copilot.js` |
| `workspaceDir` | 可选；默认当前关联项目目录，spec/snapshot 输出目录 |
| `outlinesDir` | 测试大纲目录；面板从该目录读取 `.md` / `.txt`，并在同目录维护 `outlines.manifest.json` 关联元数据 |
| `defaultOutline` | 仅在没有需求/任务上下文时作为兜底；有上下文时不再静默使用默认大纲 |
| `targetUrl` | 未在任务/需求或 binding 上配置目标地址时的兜底地址 |
| `knowledgePath` | 可选的领域知识文件；`.json` 作为 app-contract 注入生成，`.md`/`.txt` 同时注入大纲与 spec 生成；为空则不注入 |
| `orgName` / `username` / `password` | 目标环境登录信息（UI 登录态） |
| `fixturesPath` / `allowFixtureScripts` | 项目声明的 `fixtures.json`（readOnly 共享 seed + 可变行）与 fixture 脚本开关；插件只透传路径与开关，注册表的解析、播种、清理由 core 负责 |
| `fixturesBaseUrl` | 可选；fixture 模板调后端接口的基地址，透传为 `MOM_FIXTURE_BASE_URL` |
| `fixturesToken` | 可选 secret；显式 fixture token。配置后优先使用它，不再登录 |
| `fixturesUsername` / `fixturesPassword` | fixture 专用账号，默认空（未配置即无默认账号），密码没有默认值（只存 `ctx.secrets`）；同时配置账号和密码后插件用该账号登录换 token |
| `fixturesOrgId` | 可选；fixture 账号登录后切换的组织。示例服务 `sample-service` 的接口要求 token 带组织上下文，不配会返回 `50000 缺少组织上下文` |
| `llmBaseUrl` / `llmApiKey` / `llmModel` | 生成场景与大纲使用的 LLM；由部署配置注入，仓库不提供默认值 |
| `outlineTimeoutMs` | 单次大纲生成的超时，默认 5 分钟（30s–15min） |
| `timeoutMs` | 单次 pipeline 超时，默认 15 分钟 |
| `maxRuns` | 内存中保留的运行记录数 |
| `maxHealingRetries` | 生成脚本时的自愈重试次数，默认 1 |
| `curatedOutlines` | curated 预检的大纲文件名；必须显式配置，默认空，可用逗号/换行分隔 |
| `curatedSpecs` | curated 直接执行的 spec；必须显式配置，默认空 |
| `curatedSpecDir` | curated spec 所在目录；为空时用 `<outputRoot>/scripts` |
| `curatedSeedScripts` | 可选；curated 回归前按顺序执行的幂等初始化脚本（相对路径按 `curatedSpecDir` 解析，绝对路径原样使用）。预检只校验存在且非空，执行发生在队列启动、Playwright 之前；`noRun: true` 跳过 |
| `playwrightBin` | Playwright CLI 入口；为空时从 `curatedSpecDir` 解析 `@playwright/test/cli` |
| `engine` | 生成引擎：`agent-mcp`（默认）或 `legacy-cli`；单次运行可用 `runs.start` 的 `engine` 入参覆盖 |
| `agentLabel` | agent-mcp 的 Agent 载体名（经 `acp.dispatch` 派发），默认 `opencode` |
| `agentE2eDir` | agent-mcp 的 e2e 目录，相对 `workspaceDir`，默认 `tests/e2e`；必须落在 `workspaceDir` 内 |
| `agentSeedSpec` | Project 的 `seed.spec.ts` 路径；为空时探测 `<agentE2eDir>/seed.spec.ts` |
| `agentPollIntervalMs` | 轮询 `acp.dispatch runs.get` 的间隔，默认 300ms（0–10000） |
| `agentRunTimeoutMs` | 单个 Agent 会话超时，默认 30 分钟（30s–4h） |
| `agentMaxGenerateAttempts` | 单个 CASE 的 Generator 最大尝试次数，默认 2（1–5） |
| `agentCaseConcurrency` | agent-mcp 并发生成的组数（会话数），默认 1（1–4）；面板「设置」里可直接配，单次运行也可用 `caseConcurrency` 入参覆盖 |
| `agentBatchSize` | 同一 AC 组内一次 Agent 会话批量生成的 CASE 数，默认 1（1–6）；大于 1 时整批只登录/探索一次、只启动一次 Playwright 验收；单次运行可用 `batchSize` 入参覆盖 |
| `specAuditRegenerate` | 静态校验命中时是否打回重生成，默认关闭（只告警）；单 CASE 与批量模式都生效 |
| `playwrightConfigPath` | 注入 playwright-test MCP 与固化验收的 `playwright.config.ts`；为空时用 `<agentE2eDir>/playwright.config.ts` |
| `maxConcurrentGenerations` | 生成队列并发，默认 1，可配 1–4（大纲任务与 pipeline 共用） |
| `generationRetryAttempts` | 插件级 429 重试次数，默认 2（`0` 关闭）；只对执行尚未开始的最终 429 生效 |
| `generationRetryBaseMs` | 指数退避基数，默认 5000ms（1000–60000），带 ±20% 抖动 |
| `llmRetries` | 透传给 CLI 的 `MOM_LLM_RETRIES`，默认 4；两层重试相乘，按 LLM 配额调整 |
| `canonicalPack` | 生成 env 的 canonical pack。**默认空 = 有意关闭**：保持升级前 worktree 的生成行为（`MOM_CANONICAL_HELPERS=none`，且把 `MOM_CANONICAL_PACK` 钉到 `core`，防止宿主继承的示例应用 pack 泄漏）。需要通用 core helper 时填 `core`；需要示例应用 helper 与文案改写时填 `sample-app`。非空值原样透传为 `MOM_CANONICAL_PACK` 并置 `MOM_CANONICAL_HELPERS=canonical`，插件不静默回退。pipeline 与 `outline` 两个 spawn 入口都走同一套 `canonicalEnv` |
| `gateGeneratedRatio` | 门禁：生成覆盖率绝对阈值，默认 `0.70`（0–1），同时用于 `agent-mcp` 验收覆盖率达标判定 |
| `gateGeneratedDelta` | 门禁：较上次稳定基线的增量要求，默认 `0.30`（+30pp）；仅在 scriptHash 未变时可比 |
| `curatedGateMinCases` | 门禁：curated 最少用例数，默认 `10`；实际用例少于该值时 `stable` 被拦（`curated-below-min-cases`） |
| `gateEvidenceTtlHours` | 门禁：证据有效期（小时），默认 `72`，超时后 `stable` 需重新跑 |
| `gateRequireSeedHash` | 门禁：证据未声明 `seedHash` 时是否拦截 `stable`，默认开启 |
| `quarantineGreenRuns` | quarantine 中的用例连续多少次通过后自动解除，默认 `2` |

## 能力

manifest `provides` 发布 `scenario.copilot` v1.5.0：

- `defaults.get` / `bindings.get`
- `runs.list` / `runs.get` / `runs.start` / `runs.cancel`
- `regressions.start` / `regressions.get` / `regressions.cancel`
- `outlines.list` / `outlines.generate` / `outlines.save`
- `outlines.resolve` / `outlines.associate`
- `regressions.preflight`
- `runs.resume`（`action: next | only-failed | regenerate`）
- `runs.heal`（agent-mcp 的 Healer 入口，见下）
- `gates.list` / `gates.get`（`subject`）/ `gates.review` / `gates.promote` / `gates.rollback` / `gates.evaluate`

`witops-workbench` 通过宿主能力桥调用这些方法，不直接依赖 HTTP 路由。

## agent-mcp 引擎（Phase 2）

### 三个入口

| 入口 | 行为 |
| --- | --- |
| `outlines.generate`（`engine: 'agent-mcp'`） | 经 `acp.dispatch` 启动 Planner（注入 `playwright-test` MCP + PRD/`requirementText`（上限 40k 字符）+ `targetUrl` + `seed.spec.ts`）→ 产出带 `automatable / manual / unsupported` 标注的 Markdown 大纲与 `prdCoverage` 检查；传 `preview: true` 仅返回草稿不落盘/不覆盖已有文件，否则写回 `outlinesDir` 并回填 `outlines.manifest.json`（`source: 'agent-planner'`、正确分流 `requirementIds` / `requirementCodes` / `taskKeys`、`contentHash` 是 sha256） |
| `runs.start`（`engine: 'agent-mcp'`） | 按大纲里 `automatable` 的 CASE 逐个拉起 Generator（一用例一会话，复用 `generation-queue.js` 限流）→ 单 CASE 落盘 `<workspaceDir>/<agentE2eDir>/<outline-slug>/<CASE-id>.spec.ts` → 用 Playwright JSON reporter 执行验收 → 写 `caseResults` / `coverage` / `scriptHash` / `seedHash`（由 `seed.spec.ts` 与可选 `fixturesPath` 算出）与 `solidify` 固化状态，并额外落一条 `kind: 'curated'` 的验收运行作为 curated 证据；支持 `runs.resume` 的 `only-failed` / `cases` 局部重跑未通过用例并复用已生成 spec，`stage: 'generate'` 暂停后可 `action: 'next'` 继续验收 |
| `runs.heal` | `POST /runs/heal`（`{id?, caseId?, specPath?, runReportPath?, tracePath?, errorMessage?, targetUrl?, async?}`）→ 启动 Healer → `async: true` 返回 202 任务号并可通过 `GET /runs/heal?id=` 轮询；同步返回 `{ runId, caseId, specPath, sessionStatus, outcome, patchSummary, fixmeReason }`，`outcome` ∈ `spec-fixed | product-bug | blocked` |

- `spec-fixed` 会自动重跑验收并落 `curated` 验收运行；`product-bug` 把 `PRODUCT_BUG` 失败分类写进运行（门禁 `open-product-bug` 拦截，供人工复核后建缺陷任务）；`blocked` 不写 patch、不误标缺陷。
- 门禁提示：单需求固化套件如果总用例数小于默认 `curatedGateMinCases`（10），需按该套件实际用例数配置 `curatedGateMinCases` 方可晋升 `stable`。
- Healer 返回里刻意不用 `status` 字段名：宿主把带 `status` 的返回值当成 `{status, body}` HTTP 信封，会让路由返回空对象。
- 生成运行恒为 `experimental`（与 legacy-cli 一致）：固化结论看 `solidify.state`，不要看 `status`。

### 大纲 CASE 标注

`parsePlanCases(markdown)` 只认 `### CASE-NNN 标题` 形式，按段内关键字判定：

- `automatable`（或「可自动化」）→ 逐 CASE 生成；
- `manual`（或「手工」）→ 不生成，`casePlan.cases[].state = 'manual'`；
- `unsupported`（或「不支持」）→ 不生成，`state = 'unsupported'`；
- 未标注默认按 `automatable` 走，但 `annotated: false` 会计入 `automatable` 统计，`outlines.generate` 的返回里带 `annotations: {total, automatable, manual, unsupported, annotated}`。

### 权限边界

- **白名单由 `acp.dispatch` 的 `allowedWriteGlobs` 强制**：Generator 只允许写 `<agentE2eDir>/**` 与该 CASE 自己的 spec 文件；Healer 只允许写它要修的那一个失败 spec。运行后 `acp.dispatch` 用 `git diff --name-only` + `ls-files --others` 校验，越界即该会话 `failed`。
- 插件侧另有路径校验：`agentE2eDir` 必须落在 `workspaceDir` 内（越界返回 2018），Healer 的 `specPath` 必须落在工作目录内。
- 取消：`runs.cancel` 对 agent-mcp 运行落 `cancelled` 并同步 `acp.dispatch runs.cancel` 停掉进行中的会话；插件 `onUnload` 时同样取消所有 Agent 会话，避免 MCP/Agent 进程泄漏。

### 吞吐与容错（批量模式）

- **探索复用**：Planner 被要求在大纲里写 `## 探索观察`（已核实的页面/表格/弹窗选择器与关键接口路径），插件会把该小节（也识别 `探索实测` / `页面结构` / `已核实选择器` 等标题，上限 4500 字符）注入每个 Generator 提示词；同目录已落盘的非 fixme spec 的 import / 定位器 / helper 头部也会作为「已验证 spec 参考」附带，避免每个 CASE 重新摸索通用布局。
- **批量会话超时**：批量会话的超时按 CASE 数放大（每多一个 CASE 增加 55% 基础时长，封顶 4 小时），不再用单 CASE 超时硬套整批。
- **部分结果抓回**：批量会话超时或缺少结构化汇总时，已写盘且含 `test(` 的 spec 按已生成保留，已写盘的 `test.fixme(PRODUCT_BUG|PRECONDITION_UNMET)` 按 blocked 保留；只有真正缺失的用例才降级回单用例补跑，且补跑只消耗剩余尝试次数（`agentMaxGenerateAttempts - 1`）。
- **验收超时**：Playwright 验收超时按 spec 数线性放大（每个 45 秒，下限 `timeoutMs`、上限 60 分钟）；仍超时且没有产出 JSON 报告时，运行写入 `ACCEPTANCE_TIMEOUT` 质量阻断（`quality.reasons` 里是 `acceptance-timeout`），不再静默落成 `coverageBasis=static` 再被误报为「未检测到覆盖率」。
- **失败错误透传**：验收失败用例的 Playwright 错误信息（去 ANSI、单行、≤300 字符）会写进 `caseResults[].error` 与 `casePlan.cases[].error`，不再只能单跑复现才知道原因。

### 面板

- 设置弹窗：生成引擎选择（`cfg-engine`）、Agent 载体（`cfg-agent-label`）、e2e 目录（`cfg-agent-e2e-dir`）、seed 路径、轮询间隔、单会话超时、最大尝试次数、并发组数（`cfg-agent-case-concurrency`）、单批 CASE 数（`cfg-agent-batch-size`）、静态校验打回开关（`cfg-spec-audit-regenerate`）、playwright config 路径。
- 运行列表：引擎徽标（`legacy-cli` / `agent-mcp` / `curated`）与固化状态徽标（已固化 / 固化失败 / 固化已阻塞 / 固化待定）。
- 运行详情：引擎来源行、固化状态行、`CASE 级进度` 区块（标注统计 + 逐 CASE 状态/尝试次数/错误）与「唤起 Healer」按钮（对失败运行可见，调用 `POST /runs/heal`）。

### 生成 spec 静态校验（`spec-audit.js`）

Generator 每次落盘 spec 后立刻跑一遍静态校验（`server/services/spec-audit.js`），结果写到 `run.specAudit[]`，并压成一条 `warn` 级 `quality.reasons` 原因（`code: 'spec-audit'`）。命中的规则：

| 规则 | 命中条件 | 为什么 |
| --- | --- | --- |
| `filter-scope` | `filter({ has: <非 page>.locator(...) })` | `has` 的内层 locator 相对外层候选元素查询，带根节点的 locator 永远匹配不到 |
| `static-unique-literal` | 独立固定字面量 `repeat`（已拼接动态变量/时间戳的豁免），或跨 spec 复用同一非只读搜索/非 `sharedSeeds` 的 `E2E_`/`AUTO_` 字面量 | 重复运行会撞唯一校验 |
| `no-cleanup-hook` | 调了通用写接口（`save`/`create`/`update`/`delete`/`enable`/`disable` 等）、点击确认保存按钮或填充 `AUTO_`/`E2E_TMP_` 临时数据（剥离注释），却没有 `finally` / `afterEach` / `cleanup*` | 会污染共享测试环境 |
| `row-text-snapshot` | 对 `tr` 整行取 `textContent` 做快照 | 操作列是异步渲染的，整行文本会飘 |

- 默认只告警不阻断；把 `specAuditRegenerate` 设为 `true` 时命中即打回重生成并消耗一次 attempt。
- 同一批约束也以人话写进 Generator / 批量 Generator 的 prompt（`SPEC_AUDIT_PROMPT_RULES`），先防再查。

### 测试数据清理约定

- Generator 产出的 spec 若会写数据（保存分类、新建等），必须在 `finally` 里删掉自己造的数据；`cleanup-*`/`afterEach`/`delete` 任一形式都算清理钩子。
- 唯一性字段必须带 `Date.now()` 等唯一后缀（如 `E2E_<task>_<ts>`），禁止固定字面量，禁止多个 spec 共用同一字面量。
- 项目侧可配置 `curatedSeedScripts` 在 curated 回归**前**做幂等准备（只读 seed 补齐），用于把共享环境拉回用例期望的起始状态。
- 项目侧也可自备清理脚本（如按 `E2E_`/`AUTO_` 前缀摘除残留分类）并在整改环境时一次性执行：脚本只按约定前缀删除，绝不按「看起来像测试数据」猜；被引用（存在接口草稿/历史版本引用）的节点按产品规则会被拒绝删除，需要先处理引用方。

## 大纲关联与解析

大纲文件本身仍是 `OutlineParser` 能消费的 Markdown，不写 YAML frontmatter。关联信息放在同目录的 `outlines.manifest.json`：

```json
{
  "version": 1,
  "outlines": {
    "R35627-business-category.md": {
      "title": "业务分类",
      "scope": "requirement",
      "requirementIds": ["35627"],
      "requirementCodes": ["R35627"],
      "taskKeys": [],
      "route": "/dm/model/materializedModel",
      "source": "generated",
      "status": "active",
      "contentHash": "sha256..."
    }
  }
}
```

- `outlines.associate({name, scope, requirementIds, requirementCodes, taskKeys, route, mode})`：把已有大纲关联到需求/任务；`mode=merge` 合并，`replace` 覆盖关联字段。
- `outlines.resolve({subjects})`：批量解析每个测试对象的大纲与目标地址。
- 解析优先级：显式选择 > 任务 binding > 需求 binding > manifest taskKeys > manifest requirementIds/requirementCodes > 文件名推测 > 默认大纲（仅无上下文）> 无。
- 文件名推测和默认大纲都会标记为低置信；没有显式关联时不会再把 `listOutlines()[0]` 当成兜底。
- 回归下发前调用 `regressions.preflight`，缺失原因区分 `outline-missing` / `outline-guessed` / `url-missing` / `subject-invalid`；默认拒绝执行，`allowMissing: true` 才继续。

## 生成大纲

`outlines.generate` 走 CLI 的 `outline` 命令（`<scenarioRoot>/dist/bin/scenario-copilot.js outline --json`），把页面粘贴的需求描述 / 测试要点转成 `OutlineParser` 能消费的 Markdown：`# 标题`、`## 前置条件`、`## 用例 N：名称`、编号步骤。CLI 侧提示词会要求不写登录步骤与 URL，返回后会做结构校验并把问题放进 `warnings`。

- 路由：`POST /outlines/generate`（`{title, requirementText, notes, requirementId, targetRoute, caseCount}`）、`POST /outlines/save`（`{content, name, overwrite, scope, requirementIds, requirementCodes, taskKeys, route, source, status}`）、`POST /outlines/associate`、`POST /outlines/resolve`、`POST /regressions/preflight`、`GET /outlines`
- 面板入口：测试大纲行右侧「生成大纲」，生成后可预览、命名并保存，保存后自动选中；已有大纲可点「关联当前选择」写明需求/任务关联

### 大纲一致性校验（证据驱动）

`server/services/outline-validation.js` 在生成/保存时返回 `warnings` / `outlineIssues` / `outlineBlocked`，并在 `POST /runs` 下发前做门禁。证据只读插件侧可得的文件，缺证据的规则不猜：

- 页面快照：`<workspaceDir>/runs/key-<sha256(stateKey)前16>.snapshot.json`，没有时按大纲目标路由匹配 runs 目录里最新的 `.snapshot.json`。
- `knowledgePath`：`.md` / `.txt` 当领域知识文本（只对同路由的大纲生效），`.json` 当 app-contract（`components[].selectors` 与可选的 `components[].constraints[{label, maxLength}]`）。

| issue code | 级别 | 判定 |
| --- | --- | --- |
| `weareint-class-unknown` | block | 大纲用了 `ve-` 前缀但不在 weareint-web-tools 的类（如 `.ve-pagination`；真实为 `.weint-pagination` 容器 / `.ant-pagination-*` 分页项）；给出快照可见类 |
| `antd-version-class-mismatch` | block | 快照是 AntD 1.7.8 结构（`.ant-select-selection` / `.ant-calendar-*`）而大纲用 AntD 4+ 类（`.ant-select-item-option` / `.ant-picker`） |
| `snapshot-class-family-mismatch` | warn | 库级跨家族冲突：大纲 `.weint-select` 但快照是 `.ant-select`、或 `.ant-checkbox-*` 但页面是 ve-checkbox |
| `knowledge-forbidden` | block | 大纲出现知识库「不存在」段落列出的类或文案 |
| `placeholder-copy-in-validation` | warn / block | 校验提示正则依赖 `请输入/请选择` 占位文案兜底；证据里出现真实「…不能为空」文案且正则匹配不到时升为 block |
| `maxlength-overflow-assertion` | warn / block | 大纲写「输入 N+1 个字符 → 断言超过 N 个字符提示」；大纲/证据确认 `maxlength=N` 时 block，否则提示与源码核对；明确断言值被截断到 N 的不报 |
| `default-sort-first-click` | warn | 大纲声明默认按某字段降序，又断言首次点击该表头仍 DESC、再点才切 ASC，与「默认降序、再点切升序」矛盾 |

- `POST /outlines/generate` 与 `POST /outlines/save` 在既有 `warnings` 中追加 `line N [code] message`，并在响应体给出 `outlineIssues` / `outlineBlocked`。
- `POST /runs` 在下发前运行同一校验：存在 block 级 issue 时返回错误码 `2016`，`detail` 带 `{outline, issues}`，不 spawn CLI、不创建运行；warn 级 issue 随运行写到 `outlineWarnings` / `outlineIssues`（`GET /history` / `GET /run` 可见，面板运行详情展示）。
- 门禁评估同样读取 `outlineIssues`：block 级 issue 产出 `outline-evidence-mismatch` 拦截。
- 插件侧拿不到的数据源（需 mom-cli 补）：日期面板展开后的 DOM（快照只抓初始态，如面板只有「确定」没有「取消」）、业务源码里的 `maxLength` 常量与校验文案、默认排序首点语义。对应位置：`mom-cli/packages/scenario-copilot/src/knowledge/generated/weareint.json`（组件交互/页脚动作契约）、`src/knowledge/app-contract.ts`（采集 `constraints` 与校验文案）、`src/outline/outline-generator.ts` 与 `src/bin/scenario-copilot.ts`（在 `outline` 命令内提前用快照/契约校验大纲）。
- 依赖：CLI 已构建出 `dist/bin/scenario-copilot.js`，且 `llmBaseUrl` / `llmApiKey` / `llmModel` 可用；CLI 缺失时面板隐藏该按钮（`defaults.canGenerateOutline`）

## curated 回归（Regression 入口）

Regression 入口不调用 CLI pipeline、不生成 spec，只做两件事：预检 + 直接执行既有 spec。

- `GET /curated`：只读预检。`outlines[]` 校验文件存在、覆盖映射、`### CASE-` 条数；`specs[]` 校验存在且非空；`seedScripts[]` 校验 `curatedSeedScripts` 指向的脚本存在且非空；`playwright` 返回入口来源（`config` / `resolved` / `missing`）；`problems[]` 使用 `outline-missing` / `outline-invalid` / `spec-missing` / `seed-script-missing` / `seed-script-empty` / `playwright-missing` / `config-missing`。预检不执行脚本、不写业务数据。
- `POST /regressions/curated`（也支持 `POST /regressions` + `mode: 'curated'`）：预检未通过返回 400 + `code: 2011` + `detail.problems`，不创建运行记录；`noRun: true` 只记录预检结果（状态 `succeeded`，跳过初始化脚本与浏览器）。
- 实际执行：任务出队后按 `curatedSeedScripts` 顺序先执行初始化脚本（cwd 为脚本所在目录，插件注入 `MOM_TARGET_URL` / `MOM_USERNAME` / `MOM_PASSWORD` / `MOM_ORG_NAME` / `MOM_TEST_TIMEOUT`，其余 env 靠宿主进程继承，例如 `MOM_ORG_ID` 不会由插件注入、需要时由宿主 env 提供），全部退出码 0 后才启动 Playwright；任一脚本失败则运行 `failed` 且不启动 Playwright。插件随附一份不含真实业务的幂等示例脚本 `plugins/scenario-copilot/scripts/curated-seed.mjs`：部署/联调时复制到运行期 `<outputRoot>/scripts/curated-seed.mjs` 并配置 `curatedSeedScripts: ["curated-seed.mjs"]`；脚本只演示插件机制——走 `/appgw/common-system-service/api/auth/*` 登录与 `findOrgList`/`switchOrg` 建立组织上下文，再读取通用 seed 详情、标记不一致时合并原字段保存并复查，已达标时不写任何数据。示例脚本可识别的 env：`MOM_SEED_API`（seed 接口前缀，默认 `/appgw/sample-service/api/seed`）、`MOM_SEED_ID`（seed 记录 id，默认 `demo-item-1`）、`MOM_SEED_MARKER`（目标标记文案，默认 `curated-seed sample`）；真实项目的 seed 逻辑由项目自备脚本实现。部署配置示例：`curatedSeedScripts: ["curated-seed.mjs"]`（相对 `curatedSpecDir` 解析）。
- 执行时用 Playwright `--reporter=json`，插件解析 `suites[].specs[].tests[].results[]` 得到 per-case `caseResults`（标题形如 `<spec>.spec.ts › <分组> › <用例>`）与 `failedTests`，退出码非 0 即 `failed`。
- `GET /curated` 的 `specEnvWarning`：当前 curated spec 把目标地址与登录凭据写死在文件里，插件传入的 `targetUrl`/账号不生效；spec 改为读 `MOM_TARGET_URL` / `MOM_USERNAME` 后告警自动消失。
- curated 运行不支持续跑（`POST /runs/resume` 返回 2014 语义的错误），重新发起即可。

## fixture 数据隔离与专用账号

fixture 模板里的 HTTP 实体用 `{{env.MOM_TOKEN}}` 调后端接口。这个 token 不再复用 UI 登录态：UI 用 `demo-user` 登录同一个账号体系时会把共享 token 踢掉，导致 fixture 跑到一半 401。插件改为用**独立的 fixture 账号**换 token。

下发 fixture 运行（`fixturesPath` 非空）时，`env.MOM_TOKEN` 的来源按优先级：

1. `fixturesToken`（secret，显式配置）—— 直接使用，不发起任何请求；
2. `fixturesUsername` + `fixturesPassword` —— `POST <targetUrl 同源>/appgw/common-system-service/api/auth/login`，body `{p1: base64(用户名), p2: base64(密码)}`，取 `code=20000` 的 `data` 作为 token；配置了 `fixturesOrgId` 时再 `POST /appgw/common-system-service/api/auth/switchOrg`（body `{orgId}`，头 `Weareint-Token: <token>`）；
3. 两者都没配 —— 不注入 `MOM_TOKEN`，保持「fixtures 只做数据隔离、不需要 HTTP token」的旧行为。

- 登录/切组织失败会让 `POST /runs` 直接返回错误（`fixture-login-failed` / `fixture-switch-org-failed` / `fixture-credentials-missing` / `fixture-auth-base-missing`），不会静默跑出缺鉴权的运行。错误信息只带账号与网关 `code`/`msg`，不回显 token 与密码。
- 登录网关取 `targetUrl` 的 origin：面板里填的目标页面地址与 `/appgw/...` 同源，`targetUrl` 缺失时直接报错，不做 `127.0.0.1` 之类的静默兜底。
- UI 的 `username`/`password`（如 `demo-user`）与 fixture 账号完全独立：fixture 登录不会影响面板/浏览器登录态。

## 质量门禁（draft → reviewed → stable）

门禁的生命周期与策略在插件里，core CLI 只负责产出证据（覆盖率与口径、失败分类、`scriptHash`、`seedHash`、run report）。插件**不**从日志关键字反推失败分类：只读结果行与 `runReportPath` 指向的 run report。

- 三态：`draft`（默认）→ `reviewed`（人工审核）→ `stable`（可交付）。所有变更追加到 `history[]`，从不删记录。
- 评估落库：每次 generated / curated 运行收尾都会按 `stateKey` / `subjectKey` 读该运行的 `quality` 与 run report，自动写一条 `draft` 记录（`history[].actor = 'system'`、`reason = 'run-finished'`）。自动流程只写 `draft`：已有 `reviewed` / `stable` 记录只回读不覆盖，`draft → reviewed → stable` 仍必须由 actor 显式转场；`requestId` 缺省按运行 id 派生，同一运行的重复评估是幂等重放，没有质量结论（未收尾的运行）不写盘。没有记录时读取仍返回派生的 `draft`（`derived: true`）。
- `stable` 的硬条件：curated N/N 绿（且用例数 ≥ `curatedGateMinCases`）、生成覆盖率 `basis === 'executed'` 且 `≥ gateGeneratedRatio` 或较基线增量 `≥ gateGeneratedDelta`（仅在 `scriptHash` 未变时可比）、`seedHash` 未变、无 `PRODUCT_BUG` / `ENV_BLOCKED` / seed 只读行被改写、证据未过期（`gateEvidenceTtlHours`）、产物指纹未变、零 quarantine。
- 失败分类策略：`PRODUCT_BUG`（确认产品 bug）/ `ENV_BLOCKED` 拦截；`PRODUCT_BUG_SUSPECTED`（疑似产品 bug，待人工复核）只提示 `suspected-product-bug` 不阻断；`UNKNOWN` 拦截 `stable`（`reviewed` 只提示）；`FLOW_DRIFT` / `FIXTURE_MISSING` / `FLAKE` 只提示；seed 被改写（`mutatedReadOnly` 非空）拦截。
- 失败归因：证据里的失败项保留 `category` / `owner` / `reason` / `stepId` / `errorMessage` / `hasTrace` / `hasErrorContext`，`evaluateGate` 结果带 `failureAttribution` 摘要（仅报 trace / errorContext 有无），面板失败列表直接展示分类名、归因理由与证据指针。
- 自动失效：`stable` 之后新运行的 `scriptHash` / curated spec 指纹 / `seedHash` 变化，记录自动回到 `reviewed` 并写 `invalidatedReason: 'artifact-changed'`；重新晋升需要一轮新的绿色运行。
- 阻塞原因统一是 `{code, severity: 'block'|'warn', message}`，面板直接展示，CI 读 409 响应的 `detail.reasons`。
- 没有角色模型：`actor` 只做留痕（为空返回 400 `gate-actor-required`），不是权限控制；`requestId`（或 `idempotency-key` 头）保证幂等，同一 `requestId` 重放返回 `replayed: true`，载荷不同返回 409 `idempotency-conflict`。
- 写入串行化：`ctx.store` 是整数组覆盖写且没有 CAS，所有转场走同一条 promise 链，避免两个面板页签互相覆盖。

路由（宿主路由是精确路径匹配，没有 `:param`，单对象读取用 `?subject=`）：

| 路由 | 说明 |
| --- | --- |
| `GET /gates` | 所有晋升记录 + 当前生效策略（`policy`） |
| `GET /gates?subject=<stateKey\|subjectKey\|runId>` | 单个门禁对象；没有记录时返回派生的 `draft`（`derived: true`），不写盘 |
| `POST /gates/review` | `draft → reviewed`，`{subject, actor, requestId, runId?, reason?}` |
| `POST /gates/promote` | `reviewed → stable`，同一形状；阻断返回 409 + `detail.reasons` |
| `POST /gates/rollback` | `stable → reviewed`，保留证据并标 `invalidatedReason: 'manual-rollback'` |
| `POST /gates/evaluate` | 显式评估：`{subject\|runId, actor, requestId?, reason?}`，把指定运行重新落库为 `draft`；与自动落库同载荷时返回 `replayed: true`，记录是 `reviewed` / `stable` 时返回 `skipped: true` + `reason: 'record-<state>'` |

`GET /history` 与 `GET /run` 的每条运行额外带 `gate: {state, rev, reasons, quarantine}`（追加字段，不改既有形状），以及 Phase 5 新增的证据字段 `runReportPath` / `coverageBasis` / `failures` / `scriptHash` / `stats`。`quarantine` 归门禁台账（curated 失败用例，连续 `quarantineGreenRuns` 次绿后自动解除），运行详情据此展示隔离清单。

运行记录还带 `heal`：core 在结果行上报 `heal` / `healing` 时透传 `{applied, skipped, rejected, patches: [{path, reason}]}`，未上报则为 `null` —— 面板区分「有 heal 统计」与「无 heal 记录」，不把缺数据渲染成 0/0/0。

运行质量语义：

- 空壳用例（`hollowCases`，生成失败、没有可执行代码）按**失败**计：`caseResults` 中匹配该 `caseId`/标题的 `passed` 条目降级为 `failed`（附 `hollow: true`、`statusReason: 'hollow-case'`），质量 `gate='failed'`、`experimental=false`、运行状态 `failed`；门禁产出 `hollow-cases` 阻断（`reviewed` 与 `stable` 都拦）。
- 占位步骤（`placeholderSteps` / `NEED_SNAPSHOT`）与选择器告警保持 Q3 语义：只作为 `warn` 原因展示，不单独拦截、不把运行判失败。

事件：`scenario-copilot/gate.reviewed|promoted|rollback|invalidated|evaluated`。

## 生成队列与 429 退避

- 大纲生成（LLM）与 pipeline 共用同一个信号量：`maxConcurrentGenerations` 默认 1，多出来的任务进入 FIFO 队列，避免并发打 LLM 放大限流。
- 状态机：`queued → running → done | retrying → queued → … | failed`。`GET /queue` 返回 `{concurrency, running[], queued[{position}], retrying[{attempt, maxAttempts, nextRetryAt, errorCode}]}`；面板轮询 `running/queued/retrying` 并显示排队位置与重试次数。
- 事件：`scenario-copilot/generation.queued|started|retrying|failed`，`summary.queue` 只在排队/重试时有值。
- 429 分两层：CLI provider 内部按 `MOM_LLM_RETRIES`（`llmRetries`，默认 4）重试；最终仍 429 时插件级再试 `generationRetryAttempts`（默认 2），指数退避 + 抖动，优先 `--resume` 复用 chunk cache。只有"执行尚未开始"（没有 `caseResults`/`failedTests`）的 429 会自动重试，已有执行结果的失败不会重跑。
- 重启语义：实例重启时 `running` 收尾为 `failed`（运行已中断），`queued`/`retrying` 收尾为 `failed`（实例重启，排队任务已取消）；`prune`/`pruneOutlineJobs` 不会淘汰排队中的记录。

## 分阶段与续跑

CLI 的 `pipeline` 支持断点与阶段控制，插件把这些能力开放到面板：

| 机制 | CLI 参数 | 面板入口 |
| --- | --- | --- |
| 只跑前几个阶段 | `--stop-after recon\|generate\|verify\|execute` | 表单「执行阶段」下拉 |
| 复用上次脚本 | `--resume` | 「继续下一阶段」「仅重跑失败用例」自动带上 |
| 只重跑失败用例 | `--only-failed` + `--resume` | 运行详情的「仅重跑失败用例」 |
| 强制重新生成 | `--regenerate` | 运行详情的「重新生成」 |
| 状态隔离 | `--state-key <subject>::<outline>` | 自动生成，避免同一大纲被多任务互相覆盖 |

- 状态文件在 `<workspaceDir>/runs/<key>.json`，记录阶段、脚本/快照哈希、覆盖率与 `lastExecution.failedTests`
- 主动停在中间阶段的运行状态是 `paused`（不是 failed），详情里显示「停在 <阶段>」，可直接继续下一阶段
- 续跑复用的前提是大纲、UI 契约版本与页面快照哈希都没变；任一变化会自动重新生成
- 每次运行结束时 CLI 打印一条 `[scenario-copilot] result: {...}`，插件据此回填 `stage/paused/nextStage/resumed/failedTests/statePath/scriptPath/coveragePassed`
- 坏脚本语法门等结构化阻断通过结果行/run report 里的 `qualityBlock`（`{ code, message, reasons }`，无阻断为 null）回填：插件把它抬成 `quality.reasons` 的 block 级原因（如 `SYNTAX_ERROR` → `syntax-error`），运行状态判 `failed` 而不是实验态

## 使用

在客户端「自动化测试」面板，或由 `witops-workbench` 下发：

1. **回归**入口先看预检清单：已配置的大纲、已配置的 spec、Playwright 入口；全部通过后点「运行 curated 回归」（可勾选「只做预检，不执行浏览器用例」）。
2. 需要生成新 spec 时切到 **生成（实验）**入口：选择 Trellis 任务（支持归档任务）或需求级测试对象。
3. 需要新大纲时点「生成大纲」，粘贴需求后生成并保存到 `outlinesDir`。
4. 第一次填写目标页面地址；地址会写入该 subject 的 binding，下次自动带出。
5. 选择 `outlinesDir` 中的测试大纲后下发，生成版本化 spec，例如：

```text
<witops>-<trellis>-<timestamp>-v1.spec.ts
```

6. 需求级 subject 使用 `requirement:<requirementId>`，Trellis 任务使用 `trellis:<taskKey>`；回归任务按 subject 串行执行，单个失败不会中断后续对象。
7. 打开运行记录查看阶段日志、生成的 spec、per-case 结果和最终结论；排队中/重试中的运行会显示队列位置与重试次数，可直接取消。运行详情另有「Heal（自愈）」「Quarantine（隔离用例）」两个区块：core 上报了 heal 就显示 生效/跳过/拒绝 与 patch 路径，没有就明确写「无 heal 记录」；curated 失败用例进 quarantine 后显示隔离清单，没有就写「无隔离用例」。

## 内容边界（防复发）

- 插件目录内**不得**出现某个业务应用的开发态内容：真实任务号/需求号/运行号、真实账号、本地地址（如 `127.0.0.1:<port>`）、内部服务名、业务路由前缀、应用专用 spec/夹具名与业务文案/用例标题。具体禁止 token 见 `test/repo-hygiene.test.js`。
- 应用专属内容只能走**项目级注入**：项目自己仓库里的 `outlinesDir`/`curatedSpecDir`、`curatedSeedScripts`（脚本由项目自备，插件只负责按序执行）、`fixtures.json` 与 fixture 账号。插件只提供通用机制与不含真实业务的示例（`scripts/curated-seed.mjs` 示例脚本、`test/fixtures/app-fixtures.js`）。
- 守卫：`test/repo-hygiene.test.js` 扫描 `plugins/scenario-copilot` 禁止 token，新增/修改不得触发；禁止 token 在该测试里以片段拼接构造，避免自命中。
- 违反时的修法不是“改名脱敏”，而是把应用专属内容迁出插件。

## 权限

- `tasks:read`：读取 Trellis 任务与元数据
- `store`：保存任务地址、测试版本等 binding
- `events:emit` / `events:publish`：向面板推送运行状态
- `http:route`：面板通过 `/api/plugins/scenario-copilot/*` 调用插件
- `panels`：声明「自动化测试」面板
- `capabilities:provide`：发布 `scenario.copilot` 能力
