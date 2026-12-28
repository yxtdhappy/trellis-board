/**
 * agent-mcp 引擎：Playwright Test Agents（Planner / Generator / Healer）+ Playwright MCP
 * 的活浏览器闭环。
 *
 * 与 legacy-cli 的差别：不再离线分 chunk 盲写整份 spec，而是每个 CASE 单独拉起一个
 * Agent 会话，经 playwright-test MCP 在真实页面验证后固化为原生 `*.spec.ts`；
 * 插件只负责发上下文（大纲 / 用例 / URL / seed / 报告路径）与收产物。
 *
 * 底层传输走 acp-dispatch 的 `acp.dispatch` capability（runs.start / runs.get / runs.cancel），
 * 不在插件里绑死某个 CLI。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 默认使用支持 ACP 协议的 opencode（`opencode acp`）；可按需配置其他 ACP 兼容 CLI。
const DEFAULT_AGENT = 'opencode'
const DEFAULT_E2E_DIR = 'tests/e2e'
// 静态校验提示：这四条直接来自多轮真实项目验证里反复遇到的四类生成缺陷，
// 与 spec-audit.js 的规则一一对应（改规则时必须同步改这里）。
const SPEC_AUDIT_PROMPT_RULES = [
  '· 不得写 `filter({ has: dialog.locator(...) })`：`has` 的内层 locator 相对外层候选元素查询，会被永远匹配不到；内层必须用 `page.locator(...)`。',
  '· 唯一性字段（分类名称/编码等）必须带 `Date.now()` 等唯一后缀，禁止用固定字面量（如 `\'a\'.repeat(101)`）或跨 spec 复用的 `E2E_`/`AUTO_` 字面量。',
  '· 凡会新增或修改数据的用例（含修改已有 fixture 的状态/策略等），必须在 finally / afterEach 里删除自建数据或把变更的 fixture 恢复至基线，否则会污染共享环境。',
  '· 比对表格时只比对数据列（`td[col-key=...]`），禁止拿整行 `tr.textContent` 做快照断言 —— 操作列是异步渲染的。',
]
const REFERENCE_SPEC_HINT =
  '同目录已验证 spec 参考（直接复用其页面定位器、导航与清理 helper，无需重新摸索通用布局）：'
const POLL_INTERVAL_MS = 300
const CAPABILITY_TIMEOUT_MS = 30_000
const DEFAULT_AGENT_RUN_TIMEOUT_MS = 30 * 60_000
const MAX_BATCH_TIMEOUT_MS = 4 * 60 * 60_000

/** 批量会话超时：每多一个 CASE 增加 55% 基础时长，封顶 4 小时。 */
export function computeBatchTimeoutMs(baseTimeoutMs, batchLength) {
  const base =
    Number.isFinite(Number(baseTimeoutMs)) && Number(baseTimeoutMs) > 0
      ? Number(baseTimeoutMs)
      : DEFAULT_AGENT_RUN_TIMEOUT_MS
  const count = Math.max(1, Math.round(Number(batchLength) || 1))
  return Math.min(MAX_BATCH_TIMEOUT_MS, Math.round(base * (1 + (count - 1) * 0.55)))
}

function text(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

function slugify(value) {
  return (
    String(value || 'case')
      .replace(/[^\w\u4e00-\u9fa5.-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'case'
  )
}

/**
 * 为未配置 `actionTimeout` 的 Playwright 配置包一层临时兜底配置（默认 15s），
 * 防止页面弹窗遮罩拦截点击时 MCP `browser_click` 无限重试并卡死 Agent 会话。
 */
export function ensureActionTimeoutConfig(
  configPath = '',
  { actionTimeoutMs = 15_000, navigationTimeoutMs = 30_000, tmpDir = os.tmpdir() } = {},
) {
  const raw = text(configPath)
  if (!raw) return ''
  const resolved = path.resolve(raw)
  if (!fs.existsSync(resolved)) return raw
  let content = ''
  try {
    content = fs.readFileSync(resolved, 'utf8')
  } catch {
    return resolved
  }
  if (/\bactionTimeout\s*:/.test(content)) return resolved
  const ext = path.extname(resolved) || '.mjs'
  const hash = createHash('sha256')
    .update(`${resolved}\n${actionTimeoutMs}\n${navigationTimeoutMs}\n${content}`)
    .digest('hex')
    .slice(0, 12)
  const wrapperPath = path.join(tmpDir, `scenario-copilot-pw-timeout-${hash}${ext}`)
  const body =
    ext === '.cjs'
      ? [
          `const baseConfig = require(${JSON.stringify(resolved)})`,
          `const resolved = baseConfig?.default || baseConfig || {}`,
          `module.exports = { ...resolved, use: { actionTimeout: ${actionTimeoutMs}, navigationTimeout: ${navigationTimeoutMs}, ...(resolved?.use || {}) } }`,
          '',
        ].join('\n')
      : [
          `import baseConfig from ${JSON.stringify(resolved)}`,
          `const resolved = (baseConfig && typeof baseConfig === 'object' ? baseConfig.default || baseConfig : {})`,
          `export default { ...resolved, use: { actionTimeout: ${actionTimeoutMs}, navigationTimeout: ${navigationTimeoutMs}, ...(resolved?.use || {}) } }`,
          '',
        ].join('\n')
  try {
    fs.mkdirSync(path.dirname(wrapperPath), { recursive: true })
    fs.writeFileSync(wrapperPath, body, 'utf8')
    return wrapperPath
  } catch {
    return resolved
  }
}

/** playwright-test MCP server 的注入配置（acp.dispatch 透传给 session/new.mcpServers）。 */
export function buildPlaywrightMcpServer({ configPath = '', extraArgs = [] } = {}) {
  const args = ['playwright', 'run-test-mcp-server', '--headless']
  if (configPath) args.push('-c', configPath)
  args.push(...extraArgs)
  return {
    name: 'playwright-test',
    command: process.platform === 'win32' ? 'npx.cmd' : 'npx',
    args,
  }
}

/**
 * 解析大纲中的 CASE 标注：支持 `##` ~ `###### CASE-001 标题`（兼容官方 Planner 的
 * `#### CASE-001` 层级），并在正文内识别 `automatable` / `manual` / `unsupported`
 * （或中文 可自动化 / 手工 / 不支持）。返回 `[{ id, title, status, annotated }]`。
 */
export function parsePlanCases(markdown) {
  const content = String(markdown ?? '').replace(/\r\n/g, '\n')
  const lines = content.split('\n')
  const cases = []
  let current = null
  const flush = () => {
    if (!current) return
    const body = current.body.join('\n')
    const match =
      /\b(automatable|manual|unsupported)\b/i.exec(body) ||
      /(可自动化|手工|不支持)/.exec(body)
    let status = 'automatable'
    if (match) {
      const raw = (match[1] || match[0]).toLowerCase()
      status =
        raw === 'manual' || raw === '手工'
          ? 'manual'
          : raw === 'unsupported' || raw === '不支持'
            ? 'unsupported'
            : 'automatable'
    }
    cases.push({
      id: current.id,
      title: current.title,
      status,
      annotated: Boolean(match),
      body: body.trim(),
      line: current.line,
    })
    current = null
  }
  lines.forEach((line, index) => {
    const trimmed = line.trim()
    const heading = /^(#{2,6})\s+(CASE-\d+)\s*(.*)$/.exec(trimmed)
    if (heading) {
      flush()
      current = {
        level: heading[1].length,
        id: heading[2].toUpperCase(),
        title: heading[3].trim() || heading[2].toUpperCase(),
        body: [],
        line: index + 1,
      }
      return
    }
    if (current) {
      const nextHeading = /^(#{1,6})\s+/.exec(trimmed)
      if (nextHeading && nextHeading[1].length <= current.level) {
        flush()
        return
      }
      current.body.push(line)
    }
  })
  flush()
  return cases
}

/** 大纲里声明的前置 seed / 共享数据约束（给 Generator 提示用）。 */
export function outlineSeedNotes(markdown) {
  const content = String(markdown ?? '')
  const match = /(?:^|\n)\s*(?:>+\s*)?(?:#{1,6}\s*)?\*{0,2}(?:前置|seed)[^\n]*\n([\s\S]{0,600})/i.exec(
    content,
  )
  return match ? match[1].trim() : ''
}

/** 提取 Planner 写在大纲里的页面探索观察 / 真实选择器，避免每个 Generator 重复摸索。 */
export function outlineExplorationNotes(markdown) {
  const content = String(markdown ?? '').replace(/\r\n/g, '\n')
  const match =
    /(?:^|\n)(#{2,3})\s*(?:探索观察|探索实测|探索结论|页面结构|实际页面结构|页面探索|已核实选择器)[^\n]*\n([\s\S]*?)(?=\n#{1,3}\s+(?:CASE-\d+|前置|seed|测试用例|覆盖映射)|\s*$)/i.exec(
      content,
    )
  if (!match) return ''
  return match[2].trim().slice(0, 4500)
}

const MAX_PRD_CHARS = 40_000

/**
 * 抽取 PRD 验收点：优先识别显式 `ACx` / `Fx` 编号；若 PRD 全是无编号的 `- [ ] ...`
 * 复选框条目，则按出现顺序确定性编号为 AC1..ACN，供 Planner 引用与覆盖校验对齐。
 */
export function extractPrdCriteria(prdText = '') {
  const input = String(prdText ?? '').replace(/\r\n/g, '\n')
  const seen = new Set()
  const explicit = []
  const patterns = [
    // 真实 PRD 里的 AC 常出现于 `- [ ] AC1：`、`**AC2**`、`| AC3 |`、`支持 AC4 登录`
    /(?<![A-Za-z0-9_/])(AC)-?(\d+(?:\.\d+)?)(?![A-Za-z0-9_])/gi,
    // F 编号需限定结构化前缀或方括号，避免把 `升级到 F5 版本`、`F 1 规则` 误判成验收点
    /(?:^|\n)\s*(?:[-*+]|\d+[.)]|#{1,6}|\|)?\s*(?:\[[ xX]\]\s*)?(?:\*{1,2})?\[?(F)-?(\d+(?:\.\d+)?)\]?(?:\*{1,2})?(?=\s*[:：.\])、|\s]|$)/gim,
    /\[(F)-?(\d+(?:\.\d+)?)\]/gi,
  ]
  for (const pattern of patterns) {
    let match = pattern.exec(input)
    while (match) {
      const id = `${match[1].toUpperCase()}${match[2]}`
      if (!seen.has(id)) {
        seen.add(id)
        explicit.push({ id, text: '' })
      }
      match = pattern.exec(input)
    }
  }
  if (explicit.length > 0) return { mode: 'explicit', items: explicit }

  const checkboxItems = []
  const checkboxRe = /^\s*[-*+]\s*\[[ xX]\]\s+(.+)$/gm
  let cbMatch = checkboxRe.exec(input)
  while (cbMatch && checkboxItems.length < 50) {
    const label = cbMatch[1].trim()
    if (label) {
      checkboxItems.push({
        id: `AC${checkboxItems.length + 1}`,
        text: label.replace(/\s+/g, ' ').slice(0, 120),
      })
    }
    cbMatch = checkboxRe.exec(input)
  }
  return { mode: checkboxItems.length ? 'checkbox' : 'none', items: checkboxItems }
}

/** 从 PRD 与大纲抽取带编号的验收点（AC1/F2/F5.1 或复选框自动编号），检查是否存在遗漏。 */
export function checkPrdCoverage(prdText = '', outlineMarkdown = '') {
  const criteria = extractPrdCriteria(prdText)
  const required = criteria.items.map((item) => item.id)
  const collectOutline = (source) => {
    const ids = new Set()
    const pattern = /(?<![A-Za-z0-9_/])(AC|F)-?(\d+(?:\.\d+)?)\b/gi
    let match = pattern.exec(String(source ?? ''))
    while (match) {
      ids.add(`${match[1].toUpperCase()}${match[2]}`)
      match = pattern.exec(String(source ?? ''))
    }
    return [...ids]
  }
  const coveredSet = new Set(collectOutline(outlineMarkdown))
  const covered = required.filter((id) => coveredSet.has(id))
  const missing = required.filter((id) => !coveredSet.has(id))
  return { required, covered, missing }
}

export function buildPlannerPrompt({
  prdText = '',
  targetUrl = '',
  seedPath = '',
  outlineName = '',
  e2eDir = DEFAULT_E2E_DIR,
  existingPlan = '',
  route = '',
} = {}) {
  const criteria = extractPrdCriteria(prdText)
  const checklistBlock =
    criteria.mode === 'checkbox' && criteria.items.length
      ? [
          '必须覆盖的验收点清单（系统已按顺序自动编号，### CASE-NNN [ACx] 与 ## 覆盖映射 必须原样引用，禁止自造编号）：',
          ...criteria.items.map((item) => `- ${item.id}: ${item.text}`),
        ].join('\n')
      : ''
  return [
    '你是 Playwright Test Planner。按官方 playwright-test-planner 模板探索真实页面并产出测试计划。',
    '',
    '硬约束：',
    '1. 先调用 planner_setup_page 进入起始状态，再用 browser_* 工具探索（若环境通过 execute/search 挂载 MCP，检索 playwright-test 命名空间，如 tools["playwright-test"].planner_setup_page）。',
    '2. 逐条对照 PRD 验收点，用 `### CASE-NNN [ACx] 标题`（无编号时省略方括号）格式列出用例，并标注 automatable / manual / unsupported',
    '   （并发竞态、双会话审批等不可构造场景标 unsupported；需要人工判断的标 manual）。每个编号验收点必须独立对应至少一个用例，不得遗漏或把两个验收点合并进同一用例。',
    '3. 写清前置 seed 依赖；禁止修改共享 seed 数据；禁止写任何业务代码。',
    '4. 大纲末尾必须有 `## 覆盖映射` 小节（curated 回归预检硬门槛）：用表格把每个 PRD 验收点/需求点映射到覆盖它的 CASE 编号（如 `| AC1 | 左树右表结构 | CASE-001 |`）；确实无法自动化的点写 `未覆盖` 并说明原因。',
    '5. 大纲必须包含 `## 探索观察` 小节：记录你探索时核实过的页面根选择器、表格/表单/弹窗选择器与关键接口路径，供后续 Generator 直接复用，避免每个 CASE 重新摸索页面。',
    `6. 把 Markdown 计划写入 \`${outlineName || '<outlinesDir>/plan.md'}\`，不要写到其它目录。`,
    '',
    `目标地址：${targetUrl || '（未提供）'}`,
    route ? `目标路由：${route}` : '',
    `e2e 目录：${e2eDir}`,
    seedPath ? `seed spec：${seedPath}（先用它进入起始状态）` : '',
    checklistBlock,
    existingPlan ? `已有大纲（如需沿用可在此基础上补标注）：\n${existingPlan.slice(0, 12_000)}` : '',
    prdText ? `PRD 原文：\n${prdText.slice(0, MAX_PRD_CHARS)}` : '',
    '',
    '完成后只回复简短摘要（写入的文件路径 + 各 CASE 标注统计）。',
  ]
    .filter(Boolean)
    .join('\n')
}

export function buildGeneratorPrompt({
  caseId,
  caseTitle,
  caseBody = '',
  targetUrl = '',
  seedPath = '',
  specPath = '',
  e2eDir = DEFAULT_E2E_DIR,
  seedNotes = '',
  explorationNotes = '',
  referenceSpec = '',
  attempt = 1,
} = {}) {
  return [
    '你是 Playwright Test Generator。只处理下面这一个 CASE，用官方 playwright-test-generator 模板：',
    'generator_setup_page → 逐步执行并用 browser_verify_* 校验 → generator_read_log → generator_write_test（若环境通过 execute/search 挂载 MCP，检索 tools["playwright-test"].*）。',
    '',
    '硬约束：',
    `1. 只允许写入 \`${specPath}\`（以及同目录必要 fixture）；禁止修改业务源码、seed、playwright.config。`,
    `2. 必须真实执行过每一步再写测试；test(...) 标题必须以 \`${caseId}\` 开头（如 \`test('${caseId} ...', ...)\`）；禁止猜测选择器；禁止写死 URL 与账号（从环境变量读取）。`,
    '3. 写完立即用 playwright 运行该文件确认跑绿；不绿不算完成。',
    '4. 破坏性操作只在隔离 fixture 上执行，并做清理。',
    '5. 禁止使用 grep/搜索业务源码或翻查历史会话库，直接复用下面「页面探索观察」或通过 playwright-test MCP 现查实时页面。',
    ...SPEC_AUDIT_PROMPT_RULES,
    '6. 提前退出出口（禁止无意义重试耗尽超时）：不要改动断言强弱来迁就失败；若现场验证确认是产品缺陷/与 PRD 冲突（如输入框 maxlength 截断导致无法触发超长报错）或前置数据无法满足（如不足两页且禁止改共享 seed），立即写入 `test.fixme(\'PRODUCT_BUG: <原因>\', ...)` 或 `test.fixme(\'PRECONDITION_UNMET: <原因>\', ...)` 到 spec，并在回复末尾输出一行 JSON 后立即结束：',
    '   {"outcome":"product-bug|precondition-unmet","reason":"..."}',
    '',
    `CASE：${caseId} ${caseTitle}`,
    `目标地址：${targetUrl || '（未提供）'}`,
    `e2e 目录：${e2eDir}`,
    seedPath ? `seed spec（进入起始状态）：${seedPath}` : '',
    seedNotes ? `前置 seed 依赖：\n${seedNotes}` : '',
    explorationNotes ? `页面探索观察（直接复用其中已验证的选择器）：\n${explorationNotes}` : '',
    referenceSpec ? `${REFERENCE_SPEC_HINT}\n${String(referenceSpec).slice(0, 2500)}` : '',
    attempt > 1 ? `这是第 ${attempt} 次生成尝试，上一次未通过，请先诊断再动手。` : '',
    caseBody ? `CASE 步骤：\n${caseBody.slice(0, 8000)}` : '',
    '',
    `最终产物文件：${specPath}`,
  ]
    .filter(Boolean)
    .join('\n')
}

/** 从 Generator 最终回复里解析结果状态：generated | product-bug | precondition-unmet。 */
export function parseGeneratorOutcome(summary = '') {
  const value = String(summary ?? '')
  const candidates = (value.match(/\{[^{}]*\}/g) || []).reverse()
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate)
      if (parsed && typeof parsed === 'object' && typeof parsed.outcome === 'string') {
        const outcome = ['generated', 'product-bug', 'precondition-unmet'].includes(parsed.outcome)
          ? parsed.outcome
          : 'generated'
        return { outcome, reason: text(parsed.reason) }
      }
    } catch {
      // 继续尝试更靠前的 JSON 对象。
    }
  }
  const bugMatch = /test\.fixme\(\s*['"`]PRODUCT_BUG:?\s*([^'"`]*)['"`]/i.exec(value)
  if (bugMatch) return { outcome: 'product-bug', reason: text(bugMatch[1]) }
  const preMatch = /test\.fixme\(\s*['"`]PRECONDITION_UNMET:?\s*([^'"`]*)['"`]/i.exec(value)
  if (preMatch) return { outcome: 'precondition-unmet', reason: text(preMatch[1]) }
  return { outcome: 'generated', reason: '' }
}

/**
 * 按 `[ACx]` / `[Fx]` 将待生成用例聚合成同页/同模块批次；无编号时归入 `MISC` 顺序分片。
 */
export function groupCasesByAc(cases = [], { maxGroupSize = 4 } = {}) {
  const limit = Math.max(1, Math.min(6, Math.round(Number(maxGroupSize) || 1)))
  const list = Array.isArray(cases) ? cases : []
  if (limit <= 1) {
    return list.map((item) => ({ groupKey: item.id, cases: [item] }))
  }
  const byGroup = new Map()
  for (const item of list) {
    const match = /\[(AC|F)-?(\d+(?:\.\d+)?)\]/i.exec(String(item?.title || ''))
    const key = match ? `${match[1].toUpperCase()}${match[2]}` : 'MISC'
    if (!byGroup.has(key)) byGroup.set(key, [])
    byGroup.get(key).push(item)
  }
  const batches = []
  for (const [groupKey, groupItems] of byGroup.entries()) {
    for (let i = 0; i < groupItems.length; i += limit) {
      batches.push({ groupKey, cases: groupItems.slice(i, i + limit) })
    }
  }
  return batches
}

/**
 * 批量 Generator 提示词：同 AC 组多个关联 CASE 复用同一 Playwright 会话与登录上下文，
 * 每个 CASE 仍写回各自独立的 `specPath`（`CASE-NNN.spec.ts`），单点阻塞互不拖累。
 */
export function buildBatchGeneratorPrompt({
  groupKey = '',
  items = [],
  targetUrl = '',
  seedPath = '',
  e2eDir = DEFAULT_E2E_DIR,
  seedNotes = '',
  explorationNotes = '',
  referenceSpec = '',
} = {}) {
  const caseSections = (Array.isArray(items) ? items : [])
    .map((item, idx) =>
      [
        `--- CASE ${idx + 1}: ${item.id} ${item.title} ---`,
        `最终产物文件：${item.specPath}`,
        item.caseBody ? `CASE 步骤：\n${String(item.caseBody).slice(0, 4000)}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n')
  return [
    `你是 Playwright Test Generator。本次同一会话需批量固化 [${groupKey || 'BATCH'}] 组的 ${items.length} 个关联 CASE（共用一次 generator_setup_page 登录与页面探索）。`,
    '流程：generator_setup_page（整批只登录/探索一次，复用同一页面上下文）→ 依次在实时页面执行每个 CASE 并写盘各自独立 spec → 全部写完后只启动一次 Playwright 验收（`npx playwright test <spec1> <spec2> ...` 一次跑完本批所有文件，不要每个 spec 单独启动）→ 最后回复结构化汇总。',
    '',
    '硬约束：',
    '1. 只能写入本批各 CASE 指定的 `最终产物文件` 路径；禁止修改业务源码、seed、playwright.config。',
    '2. 每个文件内的 `test(...)` 标题必须以对应 `CASE-NNN` 开头（如 `test(\'CASE-001 ...\', ...)`）；禁止写死 URL 与账号。',
    '3. 禁止使用 grep/搜索业务源码或翻查历史会话库，直接复用下面「页面探索观察」或通过 playwright-test MCP 现查实时页面。',
    '4. 独立退出原则：若单个 CASE 遇到产品缺陷或前提不满足（如 maxlength 截断、权限缺失、数据不足两页且禁改 seed），不要反复重试耗尽超时——立即只在该 CASE 的 spec 写入 `test.fixme(\'PRODUCT_BUG: <原因>\', ...)` 或 `test.fixme(\'PRECONDITION_UNMET: <原因>\', ...)`，然后继续处理本批下一个 CASE。',
    ...SPEC_AUDIT_PROMPT_RULES,
    '5. 完成全部 CASE 后，回复末尾必须附一行 JSON 汇报每个 CASE 结果：',
    '   {"cases":[{"id":"CASE-001","outcome":"generated|product-bug|precondition-unmet","reason":"..."}]}',
    '',
    `目标地址：${targetUrl || '（未提供）'}`,
    `e2e 目录：${e2eDir}`,
    seedPath ? `seed spec（进入起始状态）：${seedPath}` : '',
    seedNotes ? `前置 seed 依赖：\n${seedNotes}` : '',
    explorationNotes ? `页面探索观察（直接复用其中已验证的选择器）：\n${explorationNotes}` : '',
    referenceSpec ? `${REFERENCE_SPEC_HINT}\n${String(referenceSpec).slice(0, 2500)}` : '',
    '',
    caseSections,
  ]
    .filter(Boolean)
    .join('\n')
}

/** 从批量 Generator 回复中提取按 CASE ID 映射的 outcome/reason（支持嵌套 JSON 行）。 */
export function parseBatchGeneratorOutcome(summary = '') {
  const result = new Map()
  const lines = String(summary ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{') && line.includes('"cases"'))
    .reverse()
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line)
      if (!parsed || !Array.isArray(parsed.cases)) continue
      for (const entry of parsed.cases) {
        const id = text(entry?.id).toUpperCase()
        if (!id) continue
        const outcome = ['generated', 'product-bug', 'precondition-unmet'].includes(entry?.outcome)
          ? entry.outcome
          : 'generated'
        result.set(id, { outcome, reason: text(entry?.reason) })
      }
      if (result.size > 0) return result
    } catch {
      // 忽略无效 JSON 行
    }
  }
  return result
}

export function buildHealerPrompt({
  caseId,
  caseTitle,
  specPath,
  runReportPath = '',
  tracePath = '',
  errorMessage = '',
  targetUrl = '',
  seedPath = '',
} = {}) {
  return [
    '你是 Playwright Test Healer。用 test_list / test_run / test_debug 在失败现场定位问题（若环境通过 execute/search 挂载 MCP，检索 tools["playwright-test"].*）。',
    '',
    '硬约束：',
    `1. 只允许修改失败的 spec：\`${specPath}\`；禁止修改业务源码（packages/、src/ 等）。`,
    '2. 禁止改弱断言来变绿；确认是产品缺陷时改为 test.fixme("PRODUCT_BUG: <实测 vs 预期>") 并注释原因。',
    '3. 只修 locator / 等待策略 / 数据准备，不重写整份测试。',
    '4. 最终回复必须包含一行 JSON：',
    '   {"outcome":"spec-fixed|product-bug|blocked","patchSummary":"...","fixmeReason":"..."}',
    '',
    `CASE：${caseId || ''} ${caseTitle || ''}`,
    `spec：${specPath}`,
    runReportPath ? `运行报告：${runReportPath}` : '',
    tracePath ? `失败 trace：${tracePath}` : '',
    errorMessage ? `失败信息：${errorMessage.slice(0, 4000)}` : '',
    targetUrl ? `目标地址：${targetUrl}` : '',
    seedPath ? `seed spec：${seedPath}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/** 从 Agent 最终回复里解析 Healer 结构化结论。 */
export function parseHealOutcome(summary = '') {
  const value = String(summary ?? '')
  const candidates = (value.match(/\{[^{}]*\}/g) || []).reverse()
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate)
      if (parsed && typeof parsed === 'object' && typeof parsed.outcome === 'string') {
        const outcome = ['spec-fixed', 'product-bug', 'blocked'].includes(parsed.outcome)
          ? parsed.outcome
          : 'blocked'
        return {
          outcome,
          patchSummary: text(parsed.patchSummary),
          fixmeReason: text(parsed.fixmeReason),
        }
      }
    } catch {
      // 继续尝试更靠前的 `{`。
    }
  }
  if (/PRODUCT_BUG/i.test(value)) {
    const match = /test\.fixme\(\s*['"`]PRODUCT_BUG:?\s*([^'"`]*)['"`]/.exec(value)
    return { outcome: 'product-bug', patchSummary: '', fixmeReason: text(match?.[1]) }
  }
  return { outcome: 'blocked', patchSummary: '', fixmeReason: '' }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 创建 agent-mcp 引擎实例。`call(method, params)` 由 scenario.js 注入
 * （通常是 ctx.capabilities.call('acp.dispatch', method, params) 的薄封装）。
 */
export function createAgentMcpEngine({
  call,
  config = {},
  log = () => {},
  pollIntervalMs = POLL_INTERVAL_MS,
  runTimeoutMs = 30 * 60_000,
  onRunStarted = () => {},
}) {
  const inflight = new Set()

  // config 会被 setSettings 原地替换字段，所以这里每次调用时读，不缓存到闭包。
  function interval() {
    const value = Number(config.agentPollIntervalMs)
    return Number.isFinite(value) && value >= 0 ? value : pollIntervalMs
  }

  function timeout() {
    const value = Number(config.agentRunTimeoutMs)
    return Number.isFinite(value) && value > 0 ? value : runTimeoutMs
  }

  function agentLabel() {
    return text(config.agentLabel) || DEFAULT_AGENT
  }

  function mcpServer(overrideConfigPath = '') {
    // 注意：Playwright 1.62 的 run-test-mcp-server 不接受 --output-dir（unknown option），
    // 传了会导致 MCP 服务器起不来、Agent 会话里看不到 playwright-test 工具。
    const rawConfigPath = text(overrideConfigPath) || text(config.playwrightConfigPath)
    const configPath = ensureActionTimeoutConfig(rawConfigPath)
    return buildPlaywrightMcpServer({ configPath })
  }

  async function waitFor(runId, { timeoutMs = runTimeoutMs, onProgress = () => {} } = {}) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const record = await call('runs.get', { runId })
      onProgress(record)
      if (!record || record.status !== 'running') return record
      if (Date.now() > deadline) {
        await call('runs.cancel', { runId }).catch(() => {})
        return { ...record, status: 'timeout', error: `Agent 运行超时（${timeoutMs}ms）` }
      }
      await sleep(interval())
    }
  }

  /** 启动一个一用例一会话的 Agent 任务并等待结束。 */
  async function runSession({
    label,
    prompt,
    cwd,
    allowedWriteGlobs = [],
    timeoutMs = timeout(),
    env = {},
    configPath = '',
    onRunStarted: onStarted = onRunStarted,
  }) {
    const started = await call('runs.start', {
      label,
      agent: agentLabel(),
      cwd,
      prompt,
      mcpServers: [mcpServer(configPath)],
      env,
      timeoutMs,
      allowedWriteGlobs,
    })
    const runId = started?.runId
    if (!runId) throw new Error('acp.dispatch 未返回 runId')
    inflight.add(runId)
    onStarted({ label, runId, cwd })
    try {
      const record = await waitFor(runId, { timeoutMs })
      return { runId, record }
    } finally {
      inflight.delete(runId)
    }
  }

  async function cancel(runId) {
    const id = text(runId)
    if (id) {
      inflight.delete(id)
      await call('runs.cancel', { runId: id }).catch(() => {})
      return
    }
    for (const activeId of [...inflight]) {
      inflight.delete(activeId)
      await call('runs.cancel', { runId: activeId }).catch(() => {})
    }
  }

  return { agentLabel, mcpServer, runSession, waitFor, cancel, inflight }
}

export { DEFAULT_AGENT, DEFAULT_E2E_DIR }
