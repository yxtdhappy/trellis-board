import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import {
  buildQuality,
  deriveRunStatus,
  emptyCoverage,
  groupStatus,
  normalizeQualityBlock,
  parseFailureReason,
  parseSelectorWarnings,
  reconcileHollowCaseResults,
  resolveCoverage,
} from './run-quality.js'
import { validateOutlineWithEvidence } from './outline-validation.js'
import {
  buildCuratedCommand,
  buildSeedScriptCommand,
  computeSeedHash,
  curatedPreflight,
  parsePlaywrightJson,
  resolvePlaywrightBin,
  resolveSeedScript,
} from './curated.js'
import { classifyGenerationError, createGenerationQueue } from './generation-queue.js'
import {
  buildOutlineArgs,
  buildOutlineEnv,
  buildPipelineArgs,
  buildPipelineEnv,
  canonicalEnv,
  findCliRoot,
} from './engines/legacy-cli.js'
import { DEFAULT_AGENT } from './engines/agent-mcp.js'
import { createAgentRunner } from './engines/agent-runner.js'
import { hasFixtureAuth, resolveFixtureToken } from './fixture-auth.js'
import {
  createGateBook,
  gateError,
  gateKeyOf,
  normalizeGatePolicy,
  readRunReport,
} from './gate.js'

const PLUGIN_ID = 'scenario-copilot'
const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const PANEL_DIR = path.join(PLUGIN_DIR, 'panel')
const LOG_LIMIT = 240_000

const DEFAULTS = {
  scenarioRoot: '',
  workspaceDir: '',
  outputRoot: '',
  outlinesDir: '',
  knowledgePath: '',
  targetUrl: '',
  storageState: '',
  orgName: '',
  username: '',
  password: '',
  llmApiKey: '',
  llmBaseUrl: '',
  llmModel: '',
  maxTokens: 32768,
  effort: '',
  effortField: 'reasoning_effort',
  reconSnapshots: [],
  defaultOutline: '',
  timeoutMs: 15 * 60_000,
  maxRuns: 20,
  maxHealingRetries: 1,
  outlineTimeoutMs: 5 * 60_000,
  genChunkCases: 2,
  // curated 回归直接执行既有 spec（不生成 spec）。
  // 大纲与 spec 清单必须显式配置：每个项目的 curated 资产不同，插件不内置任何清单。
  curatedOutlines: [],
  curatedSpecs: [],
  curatedSpecDir: '',
  curatedSeedScripts: [],
  playwrightBin: '',
  // 生成队列：并发与插件级 429 重试（CLI provider 内部另有 MOM_LLM_RETRIES）。
  // 引擎：agent-mcp = Playwright Test Agents（Planner/Generator/Healer）+ Playwright MCP 闭环（默认）；
  // legacy-cli = mom-cli 离线盲生成 CLI（已冻结，仅作兼容回退或显式指定）。
  engine: 'agent-mcp',
  // agent-mcp 载体：经 acp-dispatch 派发的 Agent 命令（默认 opencode）。
  agentLabel: '',
  agentPollIntervalMs: 300,
  agentRunTimeoutMs: 30 * 60_000,
  agentMaxGenerateAttempts: 2,
  // 是否把静态校验命中当作「生成不合格」打回重生成（默认关，只报 warn）。
  specAuditRegenerate: false,
  agentCaseConcurrency: 1,
  agentBatchSize: 1,
  agentE2eDir: 'tests/e2e',
  agentSeedSpec: '',
  playwrightConfigPath: '',
  maxConcurrentGenerations: 1,
  generationRetryAttempts: 2,
  generationRetryBaseMs: 5000,
  llmRetries: 4,
  // 生成 env 的 canonical 开关：空 = 显式关闭（MOM_CANONICAL_HELPERS=none，不启用任何 pack），
  // 非空时透传为 MOM_CANONICAL_PACK（如 sample-app），由用户显式 opt-in。
  canonicalPack: '',
  // 数据隔离：项目自己声明的 fixtures.json（readOnly 共享 seed + 可变行）。
  // 插件只透传路径与开关，注册表的解析、播种、清理全部由 core 负责。
  fixturesPath: '',
  fixturesBaseUrl: '',
  // fixture 专用账号：与 UI 登录账号分开，避免共享 token 被 UI 登录踢掉。
  // 默认空 = 未配置即无默认账号；密码只走 ctx.secrets（SECRET_FIELDS），代码里不写默认值。
  fixturesUsername: '',
  fixturesPassword: '',
  fixturesOrgId: '',
  allowFixtureScripts: false,
  // 质量门禁策略：draft → reviewed → stable 的判定门槛。
  // stable 由 curated N/N + 生成覆盖率（executed 口径）共同支撑，两者都可配。
  gateGeneratedRatio: 0.7,
  gateGeneratedDelta: 0.3,
  curatedGateMinCases: 10,
  gateEvidenceTtlHours: 72,
  gateRequireSeedHash: true,
  quarantineGreenRuns: 2,
}

const ASSETS = new Map([
  ['/panel', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/core/state.js', ['core/state.js', 'text/javascript; charset=utf-8']],
  ['/views/tasks.js', ['views/tasks.js', 'text/javascript; charset=utf-8']],
  ['/views/runs.js', ['views/runs.js', 'text/javascript; charset=utf-8']],
  ['/views/quality.js', ['views/quality.js', 'text/javascript; charset=utf-8']],
  ['/views/gate.js', ['views/gate.js', 'text/javascript; charset=utf-8']],
  ['/views/curated.js', ['views/curated.js', 'text/javascript; charset=utf-8']],
  ['/dialogs/outline.js', ['dialogs/outline.js', 'text/javascript; charset=utf-8']],
  ['/dialogs/settings.js', ['dialogs/settings.js', 'text/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
])

function normalizeConfig(raw = {}) {
  return {
    ...DEFAULTS,
    ...raw,
    timeoutMs: Number.isFinite(Number(raw.timeoutMs))
      ? Math.max(60_000, Number(raw.timeoutMs))
      : DEFAULTS.timeoutMs,
    maxRuns: Number.isFinite(Number(raw.maxRuns))
      ? Math.max(1, Math.min(100, Number(raw.maxRuns)))
      : DEFAULTS.maxRuns,
    outlineTimeoutMs: Number.isFinite(Number(raw.outlineTimeoutMs))
      ? Math.max(30_000, Math.min(15 * 60_000, Number(raw.outlineTimeoutMs)))
      : DEFAULTS.outlineTimeoutMs,
    genChunkCases:
      Number.isFinite(Number(raw.genChunkCases)) && Number(raw.genChunkCases) > 0
        ? Math.max(1, Math.min(4, Math.round(Number(raw.genChunkCases))))
        : DEFAULTS.genChunkCases,
    canonicalPack: text(raw.canonicalPack),
    fixturesPath: text(raw.fixturesPath),
    fixturesBaseUrl: text(raw.fixturesBaseUrl),
    // 空字符串是合法输入（= 不配置 fixture 账号）；未提供该字段时落回默认空串。
    fixturesUsername:
      'fixturesUsername' in raw ? text(raw.fixturesUsername) : DEFAULTS.fixturesUsername,
    fixturesOrgId: text(raw.fixturesOrgId),
    allowFixtureScripts: raw.allowFixtureScripts === true,
    curatedOutlines: parseList(raw.curatedOutlines),
    curatedSpecs: parseList(raw.curatedSpecs),
    curatedSpecDir: text(raw.curatedSpecDir),
    curatedSeedScripts: parseList(raw.curatedSeedScripts),
    playwrightBin: text(raw.playwrightBin),
    maxConcurrentGenerations:
      Number.isFinite(Number(raw.maxConcurrentGenerations)) && Number(raw.maxConcurrentGenerations) > 0
        ? Math.max(1, Math.min(4, Math.round(Number(raw.maxConcurrentGenerations))))
        : DEFAULTS.maxConcurrentGenerations,
    generationRetryAttempts:
      Number.isFinite(Number(raw.generationRetryAttempts)) && Number(raw.generationRetryAttempts) >= 0
        ? Math.max(0, Math.min(5, Math.round(Number(raw.generationRetryAttempts))))
        : DEFAULTS.generationRetryAttempts,
    generationRetryBaseMs:
      Number.isFinite(Number(raw.generationRetryBaseMs)) && Number(raw.generationRetryBaseMs) > 0
        ? Math.max(1000, Math.min(60_000, Math.round(Number(raw.generationRetryBaseMs))))
        : DEFAULTS.generationRetryBaseMs,
    llmRetries:
      Number.isFinite(Number(raw.llmRetries)) && Number(raw.llmRetries) >= 0
        ? Math.max(0, Math.min(10, Math.round(Number(raw.llmRetries))))
        : DEFAULTS.llmRetries,
    engine: normalizeEngineName(raw.engine),
    agentLabel: text(raw.agentLabel),
    agentE2eDir: text(raw.agentE2eDir) || DEFAULTS.agentE2eDir,
    agentSeedSpec: text(raw.agentSeedSpec),
    playwrightConfigPath: text(raw.playwrightConfigPath),
    agentPollIntervalMs:
      Number.isFinite(Number(raw.agentPollIntervalMs)) && Number(raw.agentPollIntervalMs) >= 0
        ? Math.max(0, Math.min(10_000, Math.round(Number(raw.agentPollIntervalMs))))
        : DEFAULTS.agentPollIntervalMs,
    agentRunTimeoutMs:
      Number.isFinite(Number(raw.agentRunTimeoutMs)) && Number(raw.agentRunTimeoutMs) > 0
        ? Math.max(30_000, Math.min(4 * 60 * 60_000, Math.round(Number(raw.agentRunTimeoutMs))))
        : DEFAULTS.agentRunTimeoutMs,
    agentCaseConcurrency:
      Number.isFinite(Number(raw.agentCaseConcurrency)) && Number(raw.agentCaseConcurrency) > 0
        ? Math.max(1, Math.min(4, Math.round(Number(raw.agentCaseConcurrency))))
        : DEFAULTS.agentCaseConcurrency,
    agentBatchSize:
      Number.isFinite(Number(raw.agentBatchSize)) && Number(raw.agentBatchSize) > 0
        ? Math.max(1, Math.min(6, Math.round(Number(raw.agentBatchSize))))
        : DEFAULTS.agentBatchSize,
    agentMaxGenerateAttempts:
      Number.isFinite(Number(raw.agentMaxGenerateAttempts)) &&
      Number(raw.agentMaxGenerateAttempts) >= 0
        ? Math.max(1, Math.min(5, Math.round(Number(raw.agentMaxGenerateAttempts))))
        : DEFAULTS.agentMaxGenerateAttempts,
    specAuditRegenerate: raw.specAuditRegenerate === true,
    ...gateConfigFields(raw),
  }
}

function gatePolicyFromConfig(raw = {}) {
  return normalizeGatePolicy({
    generatedRatio: raw.gateGeneratedRatio,
    generatedDelta: raw.gateGeneratedDelta,
    curatedGateMinCases: raw.curatedGateMinCases,
    evidenceTtlHours: raw.gateEvidenceTtlHours,
    requireSeedHash: raw.gateRequireSeedHash,
    quarantineGreenRuns: raw.quarantineGreenRuns,
  })
}

/**
 * 门禁策略字段：归一化只做一次（gate.js 的 normalizeGatePolicy），避免两处 clamp 漂移。
 */
function gateConfigFields(raw = {}) {
  const policy = gatePolicyFromConfig(raw)
  return {
    gateGeneratedRatio: policy.generatedRatio,
    gateGeneratedDelta: policy.generatedDelta,
    curatedGateMinCases: policy.curatedGateMinCases,
    gateEvidenceTtlHours: policy.evidenceTtlHours,
    gateRequireSeedHash: policy.requireSeedHash,
    quarantineGreenRuns: policy.quarantineGreenRuns,
  }
}

function text(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

/**
 * 生成 env 的 canonical 开关：空 pack 显式钉到 core（同时关掉 helper 替换），
 * 防止宿主继承的 `MOM_CANONICAL_PACK=sample-app` 悄悄带进示例应用文案改写。
 * 非空 pack 显式启用（HELPERS=canonical 覆盖继承的 none），不静默回退。
 */
export { canonicalEnv }

function parseList(value) {
  if (Array.isArray(value)) {
    return value.map((item) => text(item == null ? '' : String(item))).filter(Boolean)
  }
  return text(value == null ? '' : String(value))
    .split(/[\s,，;；]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function slugify(value) {
  return (
    String(value || 'scenario')
      .replace(/[^\w\u4e00-\u9fa5.-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'scenario'
  )
}

function testVersionStamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
}

function taskNumbers(task, taskKey) {
  const meta = task.meta && typeof task.meta === 'object' ? task.meta : {}
  const witops =
    text(meta.witops_task_id) ||
    text(meta.platform_task_id) ||
    text(meta.requirement_id) ||
    'WIT-NA'
  const base = path.basename(task.relativeDir || '') || text(task.id) || 'trellis-NA'
  const uid = createHash('sha1').update(taskKey).digest('hex').slice(0, 6)
  return { witops, trellis: `${base}-${uid}` }
}

function requirementNumbers(subject) {
  const code = text(subject.requirementCode) || text(subject.requirementId) || 'REQ-NA'
  return { witops: code, trellis: '' }
}

/** 从任务 meta / 标题 / 目录名抽取关联需求 id 与 R 码编号（对齐 witops-workbench 的 codesOf 规则）。 */
export function taskRequirementRef(task) {
  const meta = task?.meta && typeof task.meta === 'object' ? task.meta : {}
  let codeFromText = ''
  for (const value of [meta.code, task?.title, task?.relativeDir]) {
    const match = /\b(R\d{5,6})\b/i.exec(text(value))
    if (match) {
      codeFromText = match[1].toUpperCase()
      break
    }
  }
  return {
    requirementId: text(meta.requirementId) || text(meta.requirement_id),
    requirementCode:
      text(meta.requirementCode) || text(meta.requirement_code) || codeFromText || '',
  }
}

/** 安全读取 Trellis 任务目录内的描述 / task.md / prd.md（拦截 ../.. 路径逃逸）。 */
export function readTaskOutlineFiles(projectPath, relativeDir, task = {}) {
  const parts = [
    `## 当前任务\n- ${text(task.title)}`,
    task.status ? `- 状态: ${text(task.status)}` : '',
    relativeDir ? `- 目录: ${text(relativeDir)}` : '',
  ].filter(Boolean)
  if (text(projectPath) && text(relativeDir)) {
    const root = path.resolve(projectPath, '.trellis', 'tasks')
    const dir = path.resolve(root, relativeDir)
    if (dir === root || dir.startsWith(root + path.sep)) {
      const readTrimmed = (filename, limit = 20_000) => {
        try {
          const file = path.join(dir, filename)
          return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').slice(0, limit) : ''
        } catch {
          return ''
        }
      }
      try {
        const taskJsonRaw = readTrimmed('task.json', 10_000)
        if (taskJsonRaw) {
          const parsed = JSON.parse(taskJsonRaw)
          const desc = text(parsed?.description) || text(parsed?.notes)
          if (desc) parts.push(`### 任务描述\n${desc}`)
        }
      } catch {
        // 忽略解析失败的 task.json
      }
      const taskMd = readTrimmed('task.md')
      if (taskMd.trim()) parts.push(`### 平台原文（task.md）\n${taskMd}`)
      const prdMd = readTrimmed('prd.md')
      if (prdMd.trim() && !/prd\.md 尚未生成|平台原文在 `task\.md`/.test(prdMd)) {
        parts.push(`### 任务 PRD\n${prdMd}`)
      }
    }
  }
  return parts.join('\n\n')
}

const OUTLINE_MANIFEST = 'outlines.manifest.json'

/** 引擎名归一化：默认 agent-mcp，仅显式传 legacy-cli 时切回冻结旧引擎。 */
export function normalizeEngineName(value) {
  const name = text(value)
  return name === 'legacy-cli' ? 'legacy-cli' : 'agent-mcp'
}

/**
 * 判断一次运行由哪个引擎执行。默认优先 agent-mcp；若显式指定则按输入切换；
 * 若默认 agent-mcp 但 ACP 未就绪且本地有 CLI，自动回退 legacy-cli 保持可用。
 */
function engineOf(config, input) {
  return normalizeEngineName(text(input?.engine) || config.engine)
}

function outlineDirOf(config) {
  const configured = text(config.outlinesDir)
  return configured ? path.resolve(configured) : ''
}

function outlineManifestPath(config) {
  const directory = outlineDirOf(config)
  return directory ? path.join(directory, OUTLINE_MANIFEST) : ''
}

function emptyManifest() {
  return { version: 1, outlines: {} }
}

function readManifest(config) {
  const file = outlineManifestPath(config)
  if (!file || !fs.existsSync(file)) return emptyManifest()
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    const outlines =
      parsed && typeof parsed === 'object' && parsed.outlines && typeof parsed.outlines === 'object'
        ? parsed.outlines
        : {}
    return { version: 1, outlines: { ...outlines } }
  } catch {
    // Manifest 只是辅助索引：损坏时回退到纯文件列表，不能阻塞已有大纲运行。
    return emptyManifest()
  }
}

function writeManifest(config, manifest) {
  const file = outlineManifestPath(config)
  if (!file) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  const payload = { version: 1, outlines: manifest?.outlines || {} }
  fs.writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  fs.renameSync(temp, file)
}

function outlineStem(name) {
  return String(name || '').replace(/\.(md|txt)$/i, '')
}

function normalizePrdCoverage(value) {
  if (!value || typeof value !== 'object') return null
  const required = parseList(value.required)
  const covered = parseList(value.covered)
  const missing = parseList(value.missing)
  if (!required.length && !covered.length && !missing.length) return null
  return { required, covered, missing }
}

function normalizeOutlineMeta(value = {}, fallbackName = '') {
  const source = value && typeof value === 'object' ? value : {}
  const prdCoverage = normalizePrdCoverage(source.prdCoverage)
  return {
    title: text(source.title) || outlineStem(fallbackName),
    scope: ['requirement', 'task'].includes(text(source.scope))
      ? text(source.scope)
      : 'requirement',
    requirementIds: parseList(source.requirementIds),
    requirementCodes: parseList(source.requirementCodes),
    taskKeys: parseList(source.taskKeys),
    route: text(source.route),
    source: text(source.source) || 'manual',
    status: ['active', 'draft', 'archived'].includes(text(source.status))
      ? text(source.status)
      : 'active',
    ...(prdCoverage ? { prdCoverage } : {}),
    createdAt: text(source.createdAt),
    updatedAt: text(source.updatedAt),
    contentHash: text(source.contentHash),
  }
}

function outlineMetaOf(manifest, name) {
  return normalizeOutlineMeta(manifest?.outlines?.[name], name)
}

function outlineHash(content) {
  return createHash('sha256')
    .update(String(content ?? ''), 'utf8')
    .digest('hex')
}

function listOutlines(config, manifest = readManifest(config)) {
  const dir = outlineDirOf(config)
  if (!dir || !fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && /\.(md|txt)$/i.test(entry.name))
    .map((entry) => {
      const meta = outlineMetaOf(manifest, entry.name)
      const file = path.join(dir, entry.name)
      return {
        name: entry.name,
        size: fs.statSync(file).size,
        ...meta,
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'))
}

function tail(textValue, limit = LOG_LIMIT) {
  const value = String(textValue ?? '')
  return value.length > limit ? `…${value.slice(-limit)}` : value
}

function summaryOf(run) {
  return {
    id: run.id,
    groupId: run.groupId || '',
    regressionName: run.regressionName || '',
    status: run.status,
    kind: run.kind === 'curated' ? 'curated' : 'generated',
    // 引擎来源：老记录没有 engine 字段，按 legacy-cli 读；curated 运行恒执行既有 spec。
    engine: run.kind === 'curated' ? 'curated' : run.engine || 'legacy-cli',
    subject: run.subject,
    subjectKey: run.subjectKey || '',
    requirementId: run.requirementId || '',
    requirementCode: run.requirementCode || '',
    taskKey: run.taskKey || '',
    taskTitle: run.taskTitle,
    outline: run.outline,
    testVersion: run.testVersion,
    stateKey: run.stateKey,
    stage: run.stage,
    paused: Boolean(run.paused),
    // 旧字段保留兼容；未知覆盖率不再默认成 true（没有结果行时不显示"覆盖率通过"）。
    coveragePassed: run.coveragePassed === true,
    coverage: run.coverage || null,
    quality: run.quality || null,
    // 结构化质量阻断（如坏脚本语法门）：无阻断时为 null，不是空对象。
    qualityBlock: run.qualityBlock || null,
    // heal 统计只在结果行上报时才有值；为 null 表示“本次没有 heal 记录”，不是 0/0/0。
    heal: run.heal || null,
    // agent-mcp：每 CASE 的生成/固化进度 + 固化状态（curated 验收是否已触发）。
    casePlan: run.casePlan || null,
    solidify: run.solidify || null,
    curatedRunId: run.curatedRunId || '',
    queue: run.queue || null,
    specEnvWarning: run.specEnvWarning || '',
    placeholderSteps: run.placeholderSteps || 0,
    assertionCount: run.assertionCount || 0,
    hollowCases: run.hollowCases || [],
    nextStage: run.nextStage || '',
    resumed: Boolean(run.resumed),
    failedTests: run.failedTests || [],
    // 旧记录 / 结果行里的空壳用例同样不能显示成 passed。
    caseResults: reconcileHollowCaseResults(run.caseResults, run.hollowCases),
    // 大纲一致性校验结果（P8）：warnings 是字符串列表，issues 带 code/severity/line。
    outlineWarnings: run.outlineWarnings || [],
    outlineIssues: run.outlineIssues || [],
    // 生成 spec 的静态校验命中（四类缺陷）：供面板/门禁用，不返回时面板拿不到。
    specAudit: run.specAudit || [],
    // curated 的 Playwright stats（expected/unexpected/skipped/flaky）是 curated N/N 门禁的原始输入。
    stats: run.stats || null,
    fixtures: run.fixtures || null,
    // Phase 5 证据字段：结果行/run report 里已有，但旧实现丢掉了。
    runReportPath: run.runReportPath || '',
    coverageBasis: run.coverageBasis || '',
    failures: run.failures || [],
    scriptHash: run.scriptHash || '',
    // 运行时的门禁结论（draft/reviewed/stable + 本次原因），由 finish() 回填。
    gate: run.gate || null,
    statePath: run.statePath || '',
    targetUrl: run.targetUrl,
    noRun: run.noRun,
    input: run.input || null,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationMs: run.durationMs,
    exitCode: run.exitCode,
    scriptPath: run.scriptPath,
    error: run.error,
  }
}

import { registerRoutes } from '../routes/index.js'

export async function startScenario(ctx) {
    const dataDir = text(ctx.paths?.dataDir)
    let projectPaths = []
    try {
      const listed = await ctx.capabilities.call('trellis.projects', 'list', {})
      projectPaths = (listed?.projects ?? []).map((project) => text(project.path)).filter(Boolean)
    } catch {
      // 项目能力不可用时退化为插件数据目录。
    }
    const baseConfig = normalizeConfig(ctx.config)
    // 宿主不再向插件注入 config（b64c51d5 之后恒为 {}），面板「配置」把非密钥项持久化到
    // plugin store，密钥（llmApiKey/password）走 ctx.secrets 加密落盘，启动时合并回配置。
    const storedSettings = await ctx.store.get('settings').catch(() => null)
    let settings = settingsFromRecord(storedSettings)
    let settingsUpdatedAt = text(storedSettings?.updatedAt)
    const secretNames = ['llmApiKey', 'password', 'fixturesToken', 'fixturesPassword']
    const secretValues = { llmApiKey: '', password: '', fixturesToken: '', fixturesPassword: '' }
    for (const name of secretNames) {
      try {
        const value = await ctx.secrets.get(`${PLUGIN_ID}/${name}`)
        if (value) secretValues[name] = String(value)
      } catch {
        // 密钥不可用时保持空值，由面板提示补齐。
      }
    }

    function settingsFromRecord(record) {
      if (!record || typeof record !== 'object') return {}
      const value = record.config
      return value && typeof value === 'object' ? { ...value } : {}
    }

    function buildConfig() {
      const merged = normalizeConfig({ ...baseConfig, ...settings })
      for (const name of secretNames) {
        if (!merged[name]) merged[name] = secretValues[name]
      }
      if (!merged.workspaceDir) {
        merged.workspaceDir = projectPaths[0] || path.join(dataDir || PLUGIN_DIR, 'workspace')
      }
      if (!merged.outlinesDir) {
        merged.outlinesDir = path.join(merged.workspaceDir, '.trellis', 'scenario-outlines')
      }
      if (!merged.outputRoot) {
        merged.outputRoot = path.join(dataDir || path.join(os.homedir(), '.scenario'), 'output')
      }
      if (!merged.storageState) {
        const candidate = path.join(
          dataDir || path.join(os.homedir(), '.scenario'),
          'storage-state.json',
        )
        if (fs.existsSync(candidate)) merged.storageState = candidate
      }
      return merged
    }

    const config = buildConfig()

    function scenarioRootCandidates() {
      const values = []
      const configured = text(config.scenarioRoot)
      if (configured) {
        values.push(
          path.resolve(configured),
          path.resolve(configured, 'packages', 'scenario-copilot'),
        )
      }
      const envRoot = text(process.env.MOM_SCENARIO_ROOT)
      if (envRoot) values.push(path.resolve(envRoot))
      for (const project of projectPaths) {
        values.push(
          path.join(project, 'packages', 'scenario-copilot'),
          path.join(project, 'node_modules', '@mom-cli', 'scenario-copilot'),
        )
      }
      if (dataDir) values.push(path.join(dataDir, 'scenario-copilot'))
      return [...new Set(values)]
    }
    const runs = new Map()
    const groups = new Map()
    const children = new Map()
    const maxRuns = config.maxRuns
    // outline 生成与 pipeline 运行共用同一个信号量：同时只允许 maxConcurrentGenerations
    // 个任务调用 LLM / 启动浏览器，其余 FIFO 排队。
    const generationQueue = createGenerationQueue({
      concurrency: config.maxConcurrentGenerations,
      attempts: config.generationRetryAttempts,
      baseMs: config.generationRetryBaseMs,
      onEvent: handleQueueEvent,
    })

    // 旧版本只持久化了 coveragePassed/placeholderSteps 等零散字段：升级后补一次派生，
    // 让历史运行也按新语义（实验态 / 质量门槛）展示，而不是继续显示“成功”。
    // 没有 statePath 说明当时没解析到结果行，旧记录的 coveragePassed 只是默认 true，不能当真。
    function hydrateStoredRun(item) {
      if (item.quality) return item
      const kind = item.kind === 'curated' ? 'curated' : 'generated'
      const coverage = resolveCoverage({
        statePath: item.statePath,
        allowRoots: [workspaceDir(), outputRoot()],
      })
      const effectiveCoverage =
        coverage.available || !item.statePath || typeof item.coveragePassed !== 'boolean'
          ? coverage
          : { ...emptyCoverage(), available: true, passed: item.coveragePassed, source: 'result' }
      const quality = buildQuality({
        kind,
        coverage: effectiveCoverage,
        placeholderSteps: item.placeholderSteps,
        assertionCount: item.assertionCount,
        hollowCases: item.hollowCases,
        failedTests: item.failedTests,
        caseResults: item.caseResults,
        paused: item.paused,
        qualityBlock: item.qualityBlock,
      })
      const status = deriveRunStatus({
        kind,
        exitCode: item.exitCode,
        paused: item.paused,
        cancelled: item.status === 'cancelled',
        quality,
      })
      return { ...item, kind, coverage: effectiveCoverage, quality, status }
    }

    const storedRuns = await ctx.store.get('runs').catch(() => null)
    if (Array.isArray(storedRuns)) {
      for (const item of storedRuns) {
        if (!item?.id) continue
        // 进程重启后内存里的运行已经不存在，持久化的 running 状态要收尾成中断，
        // 否则面板会一直显示"运行中"，也无法重跑。
        // 队列任务不会跨实例恢复：queued/retrying 收尾为失败，让用户重新发起。
        const interrupted = item.status === 'running'
        const abandoned = item.status === 'queued' || item.status === 'retrying'
        runs.set(item.id, {
          ...hydrateStoredRun({ ...item, logs: '' }),
          ...(interrupted
            ? {
                status: 'failed',
                paused: false,
                nextStage: '',
                error: '实例重启，运行已中断（可重新生成或重新发起）',
                finishedAt: item.finishedAt || new Date().toISOString(),
              }
            : {}),
          ...(abandoned
            ? {
                status: 'failed',
                paused: false,
                nextStage: '',
                queue: null,
                error: '实例重启，排队任务已取消',
                finishedAt: item.finishedAt || new Date().toISOString(),
              }
            : {}),
        })
      }
    }
    const storedGroups = await ctx.store.get('regressions').catch(() => null)
    if (Array.isArray(storedGroups)) {
      for (const item of storedGroups) {
        if (item?.id) groups.set(item.id, { ...item })
      }
    }

    // ── curated 证据快照 ────────────────────────────────────────────────────
    // `runs` 历史按 `maxRuns` 裁剪（内存 Map 与 plugin_state 都会淘汰旧记录），但 curated
    // 证据是插件级门禁台账的输入：curated 运行被裁掉后，review / promote 仍要能复用
    // curatedRunId 与 curatedSpecs。快照只留门禁要用的稳定标量（不含 logs/stdout/input），
    // 形状与运行记录一致，`evidenceFromRun` 对内存 run 与快照走同一条解析路径。
    const CURATED_EVIDENCE_KEY = 'curatedEvidence'
    const CURATED_EVIDENCE_VERSION = 1
    let curatedEvidence = null

    function curatedEvidenceSnapshot(run) {
      const copyList = (value) =>
        (Array.isArray(value) ? value : []).map((item) => ({ ...item }))
      return {
        version: CURATED_EVIDENCE_VERSION,
        savedAt: new Date().toISOString(),
        run: {
          id: text(run.id),
          kind: 'curated',
          status: text(run.status),
          subject: run.subject && typeof run.subject === 'object' ? { ...run.subject } : null,
          subjectKey: text(run.subjectKey),
          taskTitle: text(run.taskTitle),
          outline: text(run.outline),
          testVersion: text(run.testVersion),
          startedAt: text(run.startedAt),
          finishedAt: text(run.finishedAt),
          scriptPath: text(run.scriptPath),
          runReportPath: text(run.runReportPath),
          scriptHash: text(run.scriptHash),
          coverageBasis: text(run.coverageBasis),
          failures: copyList(run.failures),
          fixtures: run.fixtures && typeof run.fixtures === 'object' ? { ...run.fixtures } : null,
          stats: run.stats && typeof run.stats === 'object' ? { ...run.stats } : null,
          caseResults: copyList(run.caseResults),
          quality: run.quality ? JSON.parse(JSON.stringify(run.quality)) : null,
        },
      }
    }

    /** 只认当前版本的快照；形状不对就当没有（宁缺证据，不猜）。 */
    function readCuratedEvidence(value) {
      if (!value || typeof value !== 'object') return null
      if (value.version !== CURATED_EVIDENCE_VERSION) return null
      const run = value.run
      if (!run || typeof run !== 'object' || !text(run.id)) return null
      return { ...value, run: { ...run, kind: 'curated' } }
    }

    /** curated 运行收尾即落快照：这是裁剪后唯一还能证明 curated N/N 的证据。 */
    function rememberCuratedEvidence(run) {
      if (run?.kind !== 'curated') return
      curatedEvidence = curatedEvidenceSnapshot(run)
      ctx.store.set(CURATED_EVIDENCE_KEY, curatedEvidence).catch(() => {})
    }

    curatedEvidence = readCuratedEvidence(
      await ctx.store.get(CURATED_EVIDENCE_KEY).catch(() => null),
    )
    if (!curatedEvidence) {
      // 升级路径：旧数据没有独立快照，store 里的 runs 可能还留着 curated 运行。
      const legacy = finishedRuns().find((run) => run.kind === 'curated')
      if (legacy) curatedEvidence = curatedEvidenceSnapshot(legacy)
    }

    // ── 质量门禁台账 ────────────────────────────────────────────────────────
    // 插件持有生命周期与策略（core 只给证据）。store 没有 CAS，所有写走同一条 promise 链。
    const gateBook = createGateBook({
      load: () => ctx.store.get('promotions').catch(() => null),
      save: (records) => ctx.store.set('promotions', records),
      locate: locateGateSubject,
      policy: () => gatePolicyFromConfig(config),
      publish: (event, payload) =>
        ctx.events.publish(`scenario-copilot/gate.${event}`, payload).catch(() => {}),
    })
    await gateBook.ready()

    /** 门禁证据里 `scriptHash` / `coverage.basis` / `failures` 只有 run report 全：能读就叠上去。 */
    function withRunReport(run) {
      if (!run) return null
      const report = readRunReport(run.runReportPath, {
        allowRoots: [workspaceDir(), outputRoot()],
      })
      return report ? { ...run, report } : run
    }

    /** curated spec 内容指纹：spec 一改，stable 就跟当前被测对象对不上了。 */
    function curatedSpecHashes() {
      const settings = curatedSettings()
      return settings.specs.map((name) => {
        try {
          const hash = createHash('sha256')
            .update(fs.readFileSync(path.join(settings.specDir, name)))
            .digest('hex')
            .slice(0, 16)
          return { name, hash }
        } catch {
          return { name, hash: '' }
        }
      })
    }

    /** 已收尾的运行，按开始时间倒序（门禁只看终态运行）。 */
    function finishedRuns() {
      return [...runs.values()]
        .filter((run) => !['queued', 'running', 'retrying'].includes(run.status))
        .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
    }

    /**
     * subject → 门禁对象。subject 可以是运行 id、stateKey 或 subjectKey；
     * `curated:<project>` 是插件级 curated 记录。
     */
    function locateGateSubject(subject) {
      const key = text(subject)
      if (!key) return null
      const all = finishedRuns()
      // 内存 run 被 maxRuns 裁掉后回落到持久快照：curatedRunId 与 curatedSpecs 都还在。
      const curatedRun = withRunReport(
        all.find((run) => run.kind === 'curated') || curatedEvidence?.run || null,
      )
      const curatedSpecs = curatedSpecHashes()
      if (key.startsWith('curated:')) {
        return {
          gateKey: key,
          subjectKey: key,
          kind: 'curated',
          title: 'Curated 回归',
          generated: null,
          curated: curatedRun,
          curatedSpecs,
        }
      }
      const target =
        all.find((run) => run.id === key) ||
        all.find((run) => run.kind !== 'curated' && text(run.stateKey) === key) ||
        all.find((run) => run.kind !== 'curated' && text(run.subjectKey) === key) ||
        null
      if (!target) {
        return {
          gateKey: key,
          subjectKey: key,
          kind: 'generated',
          title: '',
          generated: null,
          curated: curatedRun,
          curatedSpecs,
        }
      }
      const gateKey = gateKeyOf(target) || key
      const latest =
        all.find((run) => run.kind !== 'curated' && text(run.stateKey) === gateKey) || target
      return {
        gateKey,
        subjectKey: text(target.subjectKey),
        kind: 'generated',
        title: text(target.taskTitle),
        generated: withRunReport(latest),
        curated: curatedRun,
        curatedSpecs,
      }
    }

    /** 运行上带的门禁快照：没有记录就是 draft（缺晋升记录不阻断，也不写盘）。 */
    function gateSnapshotFor(run) {
      const record = gateBook.peek(gateKeyOf(run))
      if (!record) return { state: 'draft', rev: 0, reasons: [], quarantine: [] }
      return {
        state: record.state,
        rev: record.rev,
        reasons: record.reasons,
        // quarantine 归门禁台账（curated 失败用例）：运行详情据此展示隔离清单。
        quarantine: record.quarantine,
      }
    }

    /** 生效中的门禁策略（归一化后），面板与 `GET /gates` 都读同一个值。 */
    function gatePolicyView() {
      return gatePolicyFromConfig(config)
    }

    /**
     * 运行收尾后的门禁记账（自动，actor=`system`）：
     * 1) `observeRun`：产物变了让 stable 失效、把 curated 失败用例记入 quarantine；
     * 2) `evaluateRun`：把这次运行的 quality / run report 落库为 draft 记录。
     * 两步都只追加证据，不自行转场到 reviewed / stable。
     */
    function observeGate(run) {
      const snapshot = withRunReport(run)
      return gateBook
        .observeRun(snapshot)
        .then(() => gateBook.evaluateRun(snapshot, { actor: 'system', reason: 'run-finished' }))
        .then((result) => {
          run.gate = gateSnapshotFor(run)
          persist()
          return result
        })
        .catch(() => null)
    }

    // HTTP / 能力共用的门禁入口：策略与持久化都在 gateBook，这里只是参数搬运。
    const gateApi = {
      list: async () => ({ ...(await gateBook.list()), policy: gatePolicyView() }),
      get: async (subject) => gateBook.get(subject),
      review: async (input = {}) => gateBook.review(input),
      promote: async (input = {}) => gateBook.promote(input),
      rollback: async (input = {}) => gateBook.rollback(input),
      // 显式评估（pilot/CI）：把指定运行重新落库为 draft；stable 记录只回读不覆盖。
      evaluate: async (input = {}) => {
        const subject = text(input.subject) || text(input.runId)
        if (!subject) {
          throw gateError('gate-subject-required', '缺少门禁对象（stateKey / subjectKey / runId）', 400)
        }
        const located = locateGateSubject(subject)
        const run = located?.kind === 'curated' ? located.curated : located?.generated
        if (!run) {
          throw gateError('gate-run-missing', `找不到可评估的运行: ${subject}`, 404, { subject })
        }
        return gateBook.evaluateRun(withRunReport(run), {
          actor: text(input.actor),
          requestId: text(input.requestId),
          reason: text(input.reason),
        })
      },
    }

    function workspaceDir() {
      return config.workspaceDir || path.join(PLUGIN_DIR, 'workspace')
    }
    // Generated specs and run state are machine-local: they must not be written into
    // the analysed repository, which belongs to somebody else.
    function outputRoot() {
      const raw = String(config.outputRoot || process.env.MOM_SCENARIO_OUTPUT || '').trim()
      if (!raw) return path.join(os.homedir(), '.scenario')
      if (raw === '~') return os.homedir()
      if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2))
      return path.resolve(raw)
    }

    function outlineValidationFor({ content = '', route = '', stateKey = '' } = {}) {
      return validateOutlineWithEvidence({
        content,
        route,
        stateKey,
        workspaceDir: workspaceDir(),
        outputRoot: outputRoot(),
        knowledgePath: text(config.knowledgePath),
      })
    }

    function persist() {
      // 排队/运行中的记录不能被 maxRuns 截掉，否则重启后看不到，也无法收尾。
      const sorted = [...runs.values()].sort((a, b) =>
        String(b.startedAt).localeCompare(String(a.startedAt)),
      )
      const active = sorted.filter((run) => ['queued', 'running', 'retrying'].includes(run.status))
      const finished = sorted
        .filter((run) => !['queued', 'running', 'retrying'].includes(run.status))
        .slice(0, Math.max(0, maxRuns - active.length))
      const latest = [...active, ...finished]
        .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
        .map(summaryOf)
      ctx.store.set('runs', latest).catch(() => {})
      const latestGroups = [...groups.values()]
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, maxRuns)
        .map((group) => ({
          ...group,
          runs: [...(group.runIds || [])],
        }))
      ctx.store.set('regressions', latestGroups).catch(() => {})
    }

    function prune() {
      const finished = [...runs.values()]
        .filter((run) => !['queued', 'running', 'retrying'].includes(run.status))
        .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))
      while (runs.size > maxRuns && finished.length) {
        const oldest = finished.shift()
        runs.delete(oldest.id)
        children.delete(oldest.id)
      }
    }

    function groupSummary(group) {
      const childRuns = (group.runIds || [])
        .map((id) => runs.get(id))
        .filter(Boolean)
        .map(summaryOf)
      return {
        id: group.id,
        name: group.name,
        status: group.status,
        total: group.subjects?.length || 0,
        done: (group.runIds?.length || 0) + (group.errors?.length || 0),
        runIds: [...(group.runIds || [])],
        errors: [...(group.errors || [])],
        runs: childRuns,
        createdAt: group.createdAt,
        startedAt: group.startedAt || null,
        finishedAt: group.finishedAt || null,
      }
    }

    function appendLog(run, chunk) {
      run.logs = tail(run.logs + String(chunk ?? ''))
    }

    const NEXT_STAGE = { recon: 'generate', generate: 'verify', verify: 'execute', execute: '' }

    function parseResultLine(logs) {
      const match = /\[scenario-copilot\] result: (\{[^\n]*\})/.exec(String(logs || ''))
      if (!match) return null
      try {
        return JSON.parse(match[1])
      } catch {
        return null
      }
    }

    // 播种元数据只在结果行里读，插件不读 fixtures.json、也不自己播种。
    function readFixtureResult(value) {
      if (!value || typeof value !== 'object') return null
      const prefix = text(value.prefix)
      if (!prefix && !text(value.runId) && !text(value.seedHash) && !text(value.registryHash)) return null
      return {
        prefix,
        runId: text(value.runId),
        seedHash: text(value.seedHash),
        registryHash: text(value.registryHash),
        entityCount: Number(value.entityCount) || 0,
        cleanup: text(value.cleanup) || 'always',
        mutatedReadOnly: Array.isArray(value.mutatedReadOnly) ? value.mutatedReadOnly.map(String) : [],
      }
    }

    /**
     * heal（自愈）统计：core 目前不把自愈结果写进状态文件/run report，这里只在结果行
     * 带 `heal` / `healing` 时透传；结构不认识就当没有（面板显示「无 heal 记录」，不猜）。
     */
    function readHealResult(value) {
      if (!value || typeof value !== 'object') return null
      const countOf = (raw) => {
        const parsed = Number(raw)
        return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : null
      }
      const applied = countOf(value.applied)
      const skipped = countOf(value.skipped)
      const rejected = countOf(value.rejected)
      const patches = (Array.isArray(value.patches) ? value.patches : [])
        .map((item) => ({ path: text(item?.path), reason: text(item?.reason) }))
        .filter((item) => item.path || item.reason)
      if (applied === null && skipped === null && rejected === null && !patches.length) return null
      return { applied: applied ?? 0, skipped: skipped ?? 0, rejected: rejected ?? 0, patches }
    }

    // CLI 在每个运行的末尾打印一条结果行，插件据此知道停在了哪个阶段、失败用例和状态文件。
    // 覆盖率与选择器告警没有完整进结果行：状态文件 > 日志 > 结果行布尔，逐级回退。
    function applyResult(run) {
      const result = parseResultLine(run.logs)
      if (result) {
        const stoppedAfter = text(result.stoppedAfter) || 'execute'
        run.resumed = Boolean(result.resumed)
        run.failedTests = Array.isArray(result.failedTests) ? result.failedTests : []
        run.caseResults = Array.isArray(result.caseResults) ? result.caseResults : []
        run.statePath = text(result.statePath)
        if (text(result.scriptPath)) run.scriptPath = text(result.scriptPath)
        run.coveragePassed = result.coveragePassed === true
        run.placeholderSteps = Number(result.placeholderSteps) || 0
        run.assertionCount = Number(result.assertionCount) || 0
        run.hollowCases = Array.isArray(result.hollowCases) ? result.hollowCases : []
        run.fixtures = readFixtureResult(result.fixtures)
        run.heal = readHealResult(result.heal ?? result.healing)
        // Phase 5：run report 路径与失败分类只在结果行里给一次，丢掉了就无法做门禁判定。
        run.runReportPath = text(result.runReportPath)
        run.failures = Array.isArray(result.failures)
          ? result.failures.map((item) => ({
              testTitle: text(item?.testTitle),
              category: text(item?.category).toUpperCase(),
              owner: text(item?.owner),
              reason: text(item?.reason),
              stepId: text(item?.stepId),
              errorMessage: text(item?.errorMessage),
              tracePath: text(item?.tracePath),
              errorContextPath: text(item?.errorContextPath),
              hasTrace: Boolean(text(item?.tracePath)),
              hasErrorContext: Boolean(text(item?.errorContextPath)),
              lastPass: text(item?.lastPass),
            }))
          : []
        // `coverageBasis` 缺失时按静态口径处理：静态覆盖率不能作为门禁证据。
        run.coverageBasis = text(result.coverageBasis) || 'static'
        run.paused = Boolean(stoppedAfter) && stoppedAfter !== 'execute'
        run.nextStage = run.paused ? NEXT_STAGE[stoppedAfter] || '' : ''
      }
      run.coverage = resolveCoverage({
        statePath: run.statePath,
        logs: run.logs,
        result,
        allowRoots: [workspaceDir(), outputRoot()],
      })
      run.selectorWarnings = Array.isArray(result?.selectorWarnings)
        ? result.selectorWarnings
        : parseSelectorWarnings(run.logs)
      // 坏脚本语法门：core 把结构化 `qualityBlock` 同时写进结果行与 run report，
      // report 是机器可读来源，缺失时回落到结果行；无阻断时两边都是 null。
      const report = readRunReport(run.runReportPath, {
        allowRoots: [workspaceDir(), outputRoot()],
      })
      run.qualityBlock = normalizeQualityBlock(
        report?.qualityBlock ?? result?.qualityBlock ?? run.qualityBlock,
      )
    }

    function recomputeRunQuality(run) {
      applyResult(run)
      run.kind = run.kind === 'curated' ? 'curated' : 'generated'
      // 空壳用例不得计入 passed：先把对应 caseResults 降级为 failed，再交给质量判定。
      run.caseResults = reconcileHollowCaseResults(run.caseResults, run.hollowCases)
      run.quality = buildQuality({
        kind: run.kind,
        coverage: run.coverage,
        placeholderSteps: run.placeholderSteps,
        assertionCount: run.assertionCount,
        hollowCases: run.hollowCases,
        selectorWarnings: run.selectorWarnings,
        specAudit: run.specAudit,
        failedTests: run.failedTests,
        caseResults: run.caseResults,
        paused: run.paused,
        qualityBlock: run.qualityBlock,
      })
      // 质量不达标 / Generate 运行一律实验态；paused 保留状态但带实验徽标；
      // 质量失败不再被折叠成"成功"，也不再清空 error。
      run.status = deriveRunStatus({
        kind: run.kind,
        exitCode: run.exitCode,
        paused: run.paused,
        cancelled: run.cancelRequested === true,
        quality: run.quality,
      })
    }

    function finish(run, status, exitCode, error) {
      // queued / retrying 也要能收尾：重试耗尽或排队中被取消时不再重新启动进程。
      if (!['running', 'queued', 'retrying'].includes(run.status)) return
      run.exitCode = exitCode
      recomputeRunQuality(run)
      if (status === 'cancelled') {
        run.status = deriveRunStatus({
          kind: run.kind,
          exitCode,
          paused: run.paused,
          cancelled: true,
          quality: run.quality,
        })
      }
      run.queue = null
      run.finishedAt = new Date().toISOString()
      // 排队等待时间不能算进运行耗时。
      run.durationMs = Date.now() - new Date(run.launchedAt || run.startedAt).getTime()
      run.error = error || run.error || null
      // 门禁状态由台账决定；本次运行是否让 stable 失效由 observeGate 回填。
      run.gate = gateSnapshotFor(run)
      children.delete(run.id)
      persist()
      rememberCuratedEvidence(run)
      ctx.events.publish('scenario-copilot/run.finished', summaryOf(run)).catch(() => {})
      void observeGate(run)
      if (run.groupId) void advanceGroup(run.groupId).catch(() => {})
    }

    // 队列可见性：summary.queue 只在 queued/retrying 时有值，终态清空。
    function trackQueuePosition(target, event, entry) {
      if (event === 'queued') {
        target.queue = {
          state: 'queued',
          position: entry.position || 0,
          attempt: entry.attempt,
          maxAttempts: entry.maxAttempts,
          nextRetryAt: '',
          errorCode: '',
        }
      } else if (event === 'started') {
        target.queue = {
          state: 'running',
          position: 0,
          attempt: entry.attempt,
          maxAttempts: entry.maxAttempts,
          nextRetryAt: '',
          errorCode: '',
        }
      } else if (event === 'retrying') {
        target.queue = {
          state: 'retrying',
          position: 0,
          attempt: entry.attempt,
          maxAttempts: entry.maxAttempts,
          nextRetryAt: entry.nextRetryAt,
          errorCode: entry.errorCode,
        }
      } else {
        target.queue = null
      }
    }

    function publishGenerationEvent(event, entry, extra = {}) {
      ctx.events
        .publish(`scenario-copilot/generation.${event}`, {
          id: entry.id,
          kind: entry.kind,
          label: entry.label,
          state: entry.state,
          attempt: entry.attempt,
          maxAttempts: entry.maxAttempts,
          nextRetryAt: entry.nextRetryAt,
          errorCode: entry.errorCode,
          ...extra,
        })
        .catch(() => {})
    }

    // 队列事件 → 运行/大纲任务状态。outline 任务与 pipeline 运行共用队列实例。
    function handleQueueEvent(event, entry) {
      if (entry.kind === 'outline') {
        const job = outlineJobs.get(entry.id)
        if (!job) return
        job.attempt = entry.attempt
        job.maxAttempts = entry.maxAttempts
        job.nextRetryAt = entry.nextRetryAt || ''
        job.errorCode = entry.errorCode || ''
        job.queuePosition = entry.position || 0
        if (event === 'queued') job.state = 'queued'
        else if (event === 'started') {
          job.state = 'running'
          job.startedAt = job.startedAt || entry.startedAt
        } else if (event === 'retrying') job.state = 'retrying'
        else if (event === 'done') {
          job.state = 'done'
          job.finishedAt = entry.finishedAt
        } else if (event === 'failed') {
          job.state = 'failed'
          job.error = job.error || entry.error
          job.finishedAt = entry.finishedAt
        } else if (event === 'cancelled') {
          job.state = 'cancelled'
          job.finishedAt = entry.finishedAt
        }
        return
      }

      const run = runs.get(entry.id)
      if (!run) return
      trackQueuePosition(run, event, entry)
      run.attempt = entry.attempt
      if (event === 'queued') {
        run.status = 'queued'
        publishGenerationEvent('queued', entry)
      } else if (event === 'started') {
        run.status = 'running'
        publishGenerationEvent('started', entry)
        ctx.events.publish('scenario-copilot/run.started', summaryOf(run)).catch(() => {})
      } else if (event === 'retrying') {
        run.status = 'retrying'
        publishGenerationEvent('retrying', entry)
      } else if (event === 'failed') {
        publishGenerationEvent('failed', entry)
        // 重试已耗尽（或不可重试）：队列不会再启动进程，这里落终态。
        finish(run, 'failed', run.exitCode, run.error || entry.error)
      }
    }

    function resolveRoot() {
      const candidates = scenarioRootCandidates()
      const root = findCliRoot(candidates)
      if (!root) {
        throw ctx.error(
          2001,
          `未找到 scenario-copilot CLI；已检查: ${candidates.join(', ') || '(无候选目录)'}`,
        )
      }
      return root
    }

    function bindingStorageKey(subject) {
      return subject.kind === 'trellis' ? subject.taskKey : subject.key
    }

    async function bindingOf(subject) {
      const value = await ctx.store.get(`binding:${bindingStorageKey(subject)}`).catch(() => null)
      if (value && typeof value === 'object') return value
      if (subject.kind === 'trellis') {
        const legacy = await ctx.store.get(`binding:${subject.key}`).catch(() => null)
        if (legacy && typeof legacy === 'object') return legacy
      }
      return {}
    }

    async function listBindings() {
      const entries = await ctx.store.list('binding:').catch(() => [])
      const map = new Map()
      for (const entry of entries) {
        const key = String(entry?.key ?? '')
        if (key.startsWith('binding:') && entry.value && typeof entry.value === 'object') {
          map.set(key.slice('binding:'.length), entry.value)
        }
      }
      return map
    }

    function taskTarget(task) {
      return (
        text(task?.meta?.testUrl) ||
        text(task?.meta?.scenarioCopilot?.targetUrl) ||
        text(task?.meta?.scenario?.targetUrl)
      )
    }

    function guessOutlineForTask(task, outlines) {
      if (!task) return ''
      const slug = path.basename(task.relativeDir || '')
      if (!slug) return ''
      return (
        outlines.find((outline) => {
          const stem = outlineStem(outline.name)
          return slug.includes(stem) || stem.includes(slug)
        })?.name ?? ''
      )
    }

    async function requirementBindingOf(requirementId) {
      const id = text(requirementId)
      if (!id) return {}
      const value = await ctx.store.get(`binding:requirement:${id}`).catch(() => null)
      return value && typeof value === 'object' ? value : {}
    }

    function outlineCandidatesForSubject(subject, options) {
      const { binding, requirementBinding, manifest, outlines, input, allowDefaultOutline } =
        options
      const available = new Set(outlines.map((outline) => outline.name))
      const candidates = []
      const seen = new Set()
      const add = (name, source, confidence) => {
        const value = text(name)
        if (!value || seen.has(value)) return
        seen.add(value)
        candidates.push({
          name: value,
          title: outlines.find((outline) => outline.name === value)?.title || outlineStem(value),
          source,
          confidence,
          available: available.has(value),
        })
      }
      const matchesRequirement = (meta) => {
        const ids = parseList(meta.requirementIds)
        const codes = parseList(meta.requirementCodes)
        return (
          (subject.requirementId && ids.includes(subject.requirementId)) ||
          (subject.requirementCode && codes.includes(subject.requirementCode))
        )
      }
      const matchesSortedByUpdate = (predicate) =>
        Object.entries(manifest.outlines || {})
          .filter(([, meta]) => predicate(meta && typeof meta === 'object' ? meta : {}))
          .sort((a, b) => String(b[1]?.updatedAt).localeCompare(String(a[1]?.updatedAt)))

      add(input.outline, 'explicit', 'high')
      if (subject.kind === 'trellis') {
        add(binding.outline, 'task-binding', 'high')
        add(requirementBinding.outline, 'requirement-binding', 'high')
        for (const [name] of matchesSortedByUpdate((meta) =>
          parseList(meta.taskKeys).includes(subject.taskKey),
        )) {
          add(name, 'manifest-task', 'high')
        }
        for (const [name] of matchesSortedByUpdate(matchesRequirement)) {
          add(name, 'manifest-requirement', 'high')
        }
        add(guessOutlineForTask(subject.task, outlines), 'filename-guess', 'low')
      } else {
        add(binding.outline, 'requirement-binding', 'high')
        for (const [name] of matchesSortedByUpdate(matchesRequirement)) {
          add(name, 'manifest-requirement', 'high')
        }
      }
      if (allowDefaultOutline) add(config.defaultOutline, 'default', 'low')

      const selected =
        candidates.find((candidate) => candidate.available) ||
        candidates.find((candidate) => candidate.source === 'explicit') ||
        null
      return { selected, candidates }
    }

    function targetUrlCandidates(subject, options) {
      const { binding, requirementBinding, task, input } = options
      const candidates = []
      const add = (url, source) => {
        const value = text(url)
        if (value) candidates.push({ url: value, source })
      }
      add(input.targetUrl, 'input')
      add(binding.targetUrl, subject.kind === 'trellis' ? 'task-binding' : 'requirement-binding')
      if (subject.kind === 'trellis') add(requirementBinding.targetUrl, 'requirement-binding')
      add(taskTarget(task), 'task-meta')
      add(config.targetUrl, 'config')
      return candidates
    }

    async function resolveOutlineForSubject(subject, raw = {}, options = {}) {
      const binding = options.binding ?? (await bindingOf(subject))
      const requirementBinding =
        options.requirementBinding ??
        (subject.kind === 'trellis' && subject.requirementId
          ? await requirementBindingOf(subject.requirementId)
          : subject.kind === 'requirement'
            ? binding
            : {})
      const manifest = options.manifest || readManifest(config)
      const outlines = options.outlines || listOutlines(config, manifest)
      const allowDefaultOutline =
        raw.allowDefaultOutline === true ||
        (raw.allowDefaultOutline === undefined && !subject.requirementId && !subject.taskKey)
      const { selected, candidates } = outlineCandidatesForSubject(subject, {
        binding,
        requirementBinding,
        manifest,
        outlines,
        input: raw,
        allowDefaultOutline,
      })
      const targets = targetUrlCandidates(subject, {
        binding,
        requirementBinding,
        task: subject.task,
        input: raw,
      })
      const target =
        targets.find((candidate) => /^https?:\/\//i.test(candidate.url)) || targets[0] || null
      return {
        outline: selected?.name || '',
        outlineTitle: selected?.title || '',
        outlineSource: selected?.source || 'none',
        outlineConfidence: selected?.confidence || 'none',
        outlineAvailable: Boolean(selected?.available),
        candidates: candidates.slice(0, 20),
        targetUrl: target?.url || '',
        targetUrlSource: target?.source || 'none',
        targetUrlCandidates: targets,
        requirementId: subject.requirementId || '',
        requirementCode: subject.requirementCode || '',
        taskKey: subject.taskKey || '',
        binding,
      }
    }

    async function resolveBatch(input = {}) {
      const subjects = Array.isArray(input.subjects)
        ? input.subjects
        : input.subject && typeof input.subject === 'object'
          ? [input.subject]
          : []
      const manifest = readManifest(config)
      const outlines = listOutlines(config, manifest)
      const results = {}
      for (const raw of subjects) {
        if (!raw || typeof raw !== 'object') continue
        const fallbackKey =
          text(raw.key) || text(raw.taskKey) || text(raw.requirementId) || 'unknown'
        try {
          const subject = await resolveSubject(raw)
          results[subject.key] = await resolveOutlineForSubject(subject, raw, {
            manifest,
            outlines,
          })
        } catch (error) {
          results[fallbackKey] = {
            outline: '',
            outlineSource: 'none',
            outlineConfidence: 'none',
            outlineAvailable: false,
            candidates: [],
            targetUrl: '',
            targetUrlSource: 'none',
            error: error.message,
          }
        }
      }
      return { results }
    }

    async function regressionPreflight(input = {}) {
      // curated 入口复用同一个预检能力，但检查的是既有 spec 资产而不是 subject 大纲。
      if (text(input.mode) === 'curated') return curatedPreflightResult()
      const subjects = Array.isArray(input.subjects) ? input.subjects : []
      const manifest = readManifest(config)
      const outlines = listOutlines(config, manifest)
      const missing = []
      for (const raw of subjects) {
        if (!raw || typeof raw !== 'object') continue
        let subject
        try {
          subject = await resolveSubject(raw)
        } catch (error) {
          missing.push({
            subjectKey: text(raw.key) || text(raw.taskKey) || text(raw.requirementId) || 'unknown',
            requirementId: text(raw.requirementId),
            taskKey: text(raw.taskKey),
            title: text(raw.title),
            reasons: ['subject-invalid'],
            error: error.message,
          })
          continue
        }
        const resolution = await resolveOutlineForSubject(subject, raw, {
          manifest,
          outlines,
        })
        const reasons = []
        if (!resolution.outline || !resolution.outlineAvailable) reasons.push('outline-missing')
        else if (['filename-guess', 'default'].includes(resolution.outlineSource)) {
          reasons.push('outline-guessed')
        }
        if (!/^https?:\/\//i.test(resolution.targetUrl)) reasons.push('url-missing')
        if (reasons.length) {
          missing.push({
            subjectKey: subject.key,
            requirementId: subject.requirementId,
            requirementCode: subject.requirementCode,
            taskKey: subject.taskKey,
            title: subject.title,
            outline: resolution.outline,
            outlineSource: resolution.outlineSource,
            targetUrl: resolution.targetUrl,
            reasons,
          })
        }
      }
      return { ready: missing.length === 0, total: subjects.length, missing }
    }

    async function resolveSubject(input = {}) {
      const raw = input?.subject && typeof input.subject === 'object' ? input.subject : input
      const explicitTaskKey = text(raw?.taskKey)
      const explicitRequirementId = text(raw?.requirementId || raw?.id)
      const kind = text(raw?.kind)

      if (kind === 'requirement' || (!explicitTaskKey && explicitRequirementId)) {
        const requirementId = explicitRequirementId || text(raw?.code)
        if (!requirementId) throw ctx.error(2005, '需求测试必须指定 requirementId')
        return {
          kind: 'requirement',
          key: `requirement:${requirementId}`,
          requirementId,
          requirementCode: text(raw?.requirementCode || raw?.code),
          taskKey: '',
          title: text(raw?.title) || `需求 ${requirementId}`,
        }
      }

      const taskKey = explicitTaskKey
      if (!taskKey) throw ctx.error(2005, '下发测试必须指定 Trellis 任务或需求')
      const task = await ctx.tasks.get({ taskKey })
      return {
        kind: 'trellis',
        key: `trellis:${taskKey}`,
        taskKey,
        requirementId: text(raw?.requirementId) || text(task.meta?.requirement_id),
        requirementCode:
          text(raw?.requirementCode || raw?.code) ||
          text(task.meta?.requirement_code || task.meta?.code),
        title: task.title,
        task,
      }
    }

    async function startRun(input = {}) {
      const subject = await resolveSubject(input)
      const task = subject.task
      const binding = await bindingOf(subject)
      const manifest = readManifest(config)
      const outlines = listOutlines(config, manifest)
      const resolution = await resolveOutlineForSubject(subject, input, {
        binding,
        manifest,
        outlines,
      })
      const outlineDir = outlineDirOf(config)
      if (!outlineDir) throw ctx.error(2002, '未配置 outlinesDir（测试大纲目录）')
      const outlineName = resolution.outline
      if (!outlineName) {
        throw ctx.error(2002, '未关联测试大纲，请先生成或选择测试大纲', {
          needOutline: true,
          subjectKey: subject.key,
          requirementId: subject.requirementId,
          taskKey: subject.taskKey,
          candidates: resolution.candidates,
        })
      }
      const outlinePath = path.join(outlineDir, path.basename(outlineName))
      if (!resolution.outlineAvailable || !fs.existsSync(outlinePath)) {
        throw ctx.error(2002, `测试大纲不存在: ${outlineName}`, {
          outlineDir,
          needOutline: true,
          subjectKey: subject.key,
          candidates: resolution.candidates,
        })
      }
      const targetUrl = resolution.targetUrl
      if (!/^https?:\/\//i.test(targetUrl)) {
        const label =
          subject.kind === 'trellis' ? `任务 ${subject.taskKey}` : `需求 ${subject.title}`
        throw ctx.error(2003, `${label} 未配置测试地址`, {
          subjectKey: subject.key,
          targetUrlSource: resolution.targetUrlSource,
        })
      }
      // 大纲 ↔ 页面快照/知识库/组件库契约一致性门禁：硬矛盾直接阻断下发，避免白跑一整轮。
      const outlineStateKey = `${subject.key}::${outlineName}`
      const outlineValidation = outlineValidationFor({
        content: fs.readFileSync(outlinePath, 'utf8'),
        route: outlineMetaOf(manifest, outlineName).route,
        stateKey: outlineStateKey,
      })
      if (outlineValidation.blocked) {
        const blocking = outlineValidation.issues.filter((issue) => issue.severity === 'block')
        throw ctx.error(2016, `大纲与页面证据不一致：${blocking[0]?.message || '存在阻断项'}`, {
          outline: outlineName,
          issues: outlineValidation.issues,
        })
      }
      const username = text(input.username) || config.username
      const password = text(input.password) || config.password
      const noRun =
        input.noRun === true ||
        (input.noRun !== false && !username && !password && !config.storageState)
      const hasAcp = !text(input.engine) ? await probeAcpDispatch() : false
      const engineName = resolveEffectiveEngine(input, hasAcp)
      if (engineName === 'agent-mcp') {
        return startAgentRun({
          subject,
          task,
          binding,
          manifest,
          outlineName,
          outlinePath,
          outlineValidation,
          targetUrl,
          resolution,
          input,
        })
      }
      const scenarioRoot = resolveRoot()
      const momRoot = path.resolve(scenarioRoot, '../..')
      const workspace = workspaceDir()
      const modulesLink = path.join(workspace, 'node_modules')
      if (!fs.existsSync(modulesLink)) {
        fs.mkdirSync(workspace, { recursive: true })
        fs.symlinkSync(path.join(momRoot, 'node_modules'), modulesLink, 'dir')
      }
      const cliPath = path.join(scenarioRoot, 'dist', 'bin', 'scenario-copilot.js')
      const specDir = path.join(outputRoot(), 'scripts')
      fs.mkdirSync(specDir, { recursive: true })
      // CLI 在 spec 同目录写 playwright.config.ts，`@playwright/test` 按 spec 目录向上解析；
      // spec 落在插件数据目录时找不到依赖，这里按 workspace 的做法链一份 momRoot 的 node_modules。
      const specModulesLink = path.join(specDir, 'node_modules')
      if (!fs.existsSync(specModulesLink)) {
        try {
          fs.symlinkSync(path.join(momRoot, 'node_modules'), specModulesLink, 'dir')
        } catch {
          // 无法建链时保持原样，由 CLI 报出具体缺失依赖。
        }
      }
      const numbers =
        subject.kind === 'trellis'
          ? taskNumbers(task, subject.taskKey)
          : requirementNumbers(subject)
      const generation = Number(binding.testGeneration || 0) + 1
      const version = `v${generation}`
      const nameParts = [numbers.witops, numbers.trellis].filter(Boolean)
      const testVersion = `${slugify(nameParts.join('-')).slice(0, 80)}-${testVersionStamp()}-${version}`
      const stateKey = outlineStateKey
      const stage = ['recon', 'generate', 'verify', 'execute'].includes(text(input.stage))
        ? text(input.stage)
        : 'execute'
      const scriptPath = path.join(specDir, `${slugify(testVersion)}.spec.ts`)
      const knowledgePath = text(config.knowledgePath)
      // fixture registry 由项目维护；插件不解析它，只把路径和开关交给引擎。
      const fixturesPath = text(config.fixturesPath)
      const args = buildPipelineArgs({
        cliPath,
        outlinePath,
        targetUrl,
        workspace,
        specDir,
        scriptPath,
        stateKey,
        stage,
        knowledgePath,
        fixturesPath,
        allowFixtureScripts: config.allowFixtureScripts === true,
        config,
        input,
        noRun,
      })
      // 项目 fixture 模板用 {{env.MOM_TOKEN}} 调后端接口：优先显式 token，否则用 fixture 专用
      // 账号登录换 token（登录失败直接下发失败，不静默跑出缺鉴权的运行）。
      // 两者都没配时不注入：只用 fixtures 做数据隔离、不需要 HTTP token 的项目保持旧行为。
      let fixtureToken = ''
      if (fixturesPath && hasFixtureAuth(config, secretValues)) {
        fixtureToken = await resolveFixtureToken(config, secretValues)
      }
      const env = buildPipelineEnv({
        baseEnv: process.env,
        config,
        targetUrl,
        username,
        password,
        orgName: text(input.orgName) || config.orgName,
        momRoot,
        fixturesPath,
        fixtureToken,
      })
      const id = `sc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      const run = {
        id,
        kind: 'generated',
        groupId: text(input.groupId),
        regressionName: text(input.regressionName),
        status: 'queued',
        subject,
        subjectKey: subject.key,
        requirementId: subject.requirementId || '',
        requirementCode: subject.requirementCode || '',
        taskKey: subject.taskKey || '',
        taskTitle: subject.title,
        outline: outlineName,
        witopsTaskNo: numbers.witops,
        trellisTaskNo: numbers.trellis,
        testVersion,
        testGeneration: generation,
        stateKey,
        stage,
        paused: false,
        nextStage: '',
        resumed: false,
        failedTests: [],
        caseResults: [],
        // 大纲一致性告警随运行留痕：门禁评估与面板可以回看（无告警时是空数组）。
        outlineWarnings: outlineValidation.warnings,
        outlineIssues: outlineValidation.issues,
        fixtures: null,
        qualityBlock: null,
        statePath: '',
        input: {
          taskKey: subject.kind === 'trellis' ? subject.taskKey : '',
          requirementId: subject.kind === 'requirement' ? subject.requirementId : '',
          requirementCode: subject.kind === 'requirement' ? subject.requirementCode : '',
          outline: outlineName,
          targetUrl,
          orgName: text(input.orgName) || config.orgName,
          noRun,
          fixturesPath: fixturesPath ? path.resolve(fixturesPath) : '',
        },
        targetUrl,
        noRun,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        durationMs: null,
        exitCode: null,
        scriptPath,
        error: null,
        logs: '',
        attempt: 0,
        engine: engineName,
        plan: { cliPath, args, env, cwd: momRoot },
      }
      runs.set(id, run)
      prune()
      // testVersion / testGeneration / binding 在 create 阶段只算一次：重试必须沿用同一个
      // 版本号，否则每次重试都新开一版并把 binding 覆盖掉。
      await ctx.store
        .set(`binding:${bindingStorageKey(subject)}`, {
          targetUrl,
          outline: outlineName,
          testGeneration: generation,
          testVersion,
          scriptPath,
          updatedAt: new Date().toISOString(),
        })
        .catch(() => {})
      generationQueue.enqueue({
        id,
        kind: 'pipeline',
        label: `${numbers.witops}-${outlineName}`,
        start: () => launchRun(run),
        maxAttempts: 1 + config.generationRetryAttempts,
      })
      persist()
      return run
    }

    /**
     * 启动（或重试）一次 pipeline。返回值给队列：
     * - resolve：进程结束或已由 finish 落终态；
     * - reject：429 且执行尚未开始，交给队列退避后重试。
     */
    function launchRun(run) {
      const plan = run.plan || {}
      return new Promise((resolve, reject) => {
        const args = [...(plan.args || [])]
        // 插件级重试优先 --resume，复用上次 chunk cache，不重新生成已完成的用例。
        if (run.attempt > 1 && !args.includes('--resume')) args.push('--resume')
        run.status = 'running'
        run.launchedAt = new Date().toISOString()
        appendLog(run, `$ node ${plan.cliPath} ${args.slice(1).join(' ')}\n`)
        if (run.attempt > 1) {
          appendLog(run, `[scenario-copilot] 限流重试第 ${run.attempt - 1} 次（复用 chunk cache）\n`)
        }
        const child = spawn(process.execPath, args, {
          cwd: plan.cwd,
          env: plan.env,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        children.set(run.id, child)
        const timer = setTimeout(() => {
          appendLog(run, `\n[scenario-copilot] 超时 ${config.timeoutMs}ms，终止进程\n`)
          child.kill('SIGTERM')
        }, config.timeoutMs)
        timer.unref?.()
        // `data` 块按任意字节边界切片：显式 utf8 解码由流内部的 StringDecoder 拼完多字节字符，
        // 否则半个汉字会被解成 U+FFFD 并污染结果行解析（失败用例标题）。
        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        child.stdout.on('data', (chunk) => appendLog(run, chunk))
        child.stderr.on('data', (chunk) => appendLog(run, chunk))
        child.on('error', (error) => {
          clearTimeout(timer)
          if (run.status !== 'running') {
            resolve(null)
            return
          }
          appendLog(run, `\n[scenario-copilot] 启动失败: ${error.message}\n`)
          finish(run, 'failed', null, error.message)
          resolve(null)
        })
        child.on('close', (code, signal) => {
          clearTimeout(timer)
          if (run.status !== 'running') {
            resolve(null)
            return
          }
          run.exitCode = code
          if (shouldRetryGeneration(run, code)) {
            appendLog(run, `\n[scenario-copilot] LLM 限流（退出码 ${code ?? signal}），等待退避后重试\n`)
            run.error = 'LLM request failed (HTTP 429)：限流后重试'
            persist()
            reject(new Error('LLM request failed (HTTP 429)：执行尚未开始，等待限流退避后重试'))
            return
          }
          const status = code === 0 ? 'succeeded' : 'failed'
          // 退出码恒为 1 的硬失败（页面快照过稀疏等）要把日志里的原因抬进 run.error。
          const reason = code === 0 ? '' : parseFailureReason(run.logs)
          const error =
            code === 0
              ? null
              : `scenario-copilot 退出码 ${code ?? signal}${reason ? `：${reason}` : ''}`
          finish(run, status, code, error)
          resolve(null)
        })
      })
    }


    /** 只有"执行尚未开始"的最终 429 才自动重试（审计 R10）。 */
    function shouldRetryGeneration(run, exitCode) {
      if (run.cancelRequested) return false
      if (exitCode === 0) return false
      if (classifyGenerationError(run.logs) !== 'RATE_LIMITED') return false
      applyResult(run)
      if ((run.failedTests || []).length > 0) return false
      if ((run.caseResults || []).length > 0) return false
      return true
    }

    function curatedSettings() {
      const specDir = text(config.curatedSpecDir)
      return {
        outlineDir:
          outlineDirOf(config) || path.join(workspaceDir(), '.trellis', 'scenario-outlines'),
        specDir: specDir ? path.resolve(specDir) : path.join(outputRoot(), 'scripts'),
        outlines: parseList(config.curatedOutlines),
        specs: parseList(config.curatedSpecs),
        seedScripts: parseList(config.curatedSeedScripts),
        playwrightBin: text(config.playwrightBin),
      }
    }

    /** curated 资产必须显式配置：缺哪项报哪项，不退回任何内置清单。 */
    function curatedMissingConfig(settings) {
      const missing = []
      if (settings.outlines.length === 0) missing.push('curatedOutlines')
      if (settings.specs.length === 0) missing.push('curatedSpecs')
      return missing
    }

    function curatedConfigProblem(missing) {
      return {
        code: 'curated-unconfigured',
        target: missing.join(', '),
        message: `curated 回归需要显式配置 ${missing.join(' 与 ')}`,
      }
    }

    function curatedPreflightResult() {
      const settings = curatedSettings()
      const preflight = curatedPreflight(settings)
      const missing = curatedMissingConfig(settings)
      if (missing.length > 0) {
        // 空清单时 curatedPreflight 只报 playwright/config；补一条配置问题码，面板与 CI 都能看到原因。
        preflight.ready = false
        preflight.problems.unshift(curatedConfigProblem(missing))
      }
      return preflight
    }

    function curatedPreflightLog(preflight) {
      const lines = [`[curated] 预检${preflight.ready ? '通过' : '未通过'}`]
      for (const outline of preflight.outlines) {
        const ok = outline.present && outline.problems.length === 0
        lines.push(`  ${ok ? '✓' : '✗'} ${outline.name}（${outline.caseCount} 个用例）`)
      }
      for (const spec of preflight.specs) {
        const ok = spec.present && spec.size > 0
        lines.push(`  ${ok ? '✓' : '✗'} ${spec.name}（${spec.size}B）`)
      }
      for (const script of preflight.seedScripts || []) {
        const ok = script.present && script.problems.length === 0
        lines.push(`  ${ok ? '✓' : '✗'} ${script.name}（${script.size}B）`)
      }
      lines.push(`  playwright：${preflight.playwright.bin || '未找到'}`)
      for (const problem of preflight.problems) lines.push(`  ! ${problem.code} ${problem.message}`)
      if (preflight.specEnvWarning) lines.push(`  ! ${preflight.specEnvWarning}`)
      return `${lines.join('\n')}\n`
    }

    function curatedEnv(run) {
      const env = { ...process.env, MOM_TEST_TIMEOUT: String(Math.min(config.timeoutMs, 120_000)) }
      const targetUrl = text(run.targetUrl) || text(config.targetUrl)
      if (targetUrl) env.MOM_TARGET_URL = targetUrl
      if (text(config.username)) env.MOM_USERNAME = text(config.username)
      if (text(config.password)) env.MOM_PASSWORD = text(config.password)
      if (text(config.orgName)) env.MOM_ORG_NAME = text(config.orgName)
      if (text(config.storageState)) env.MOM_STORAGE_STATE = path.resolve(text(config.storageState))
      return env
    }

    /** curated 运行的归属标识：按关联项目目录名区分，不绑定某个业务线的任务号。 */
    function curatedProjectKey() {
      const name = path.basename(workspaceDir())
      return name || 'default'
    }

    /**
     * curated 回归入口：预检通过后直接执行既有 spec，不生成新 spec。
     * `noRun:true` 只记录预检结果（Q5），供面板/CI 做前置检查。
     */
    function startCuratedRun(input = {}) {
      const settings = curatedSettings()
      const missing = curatedMissingConfig(settings)
      if (missing.length > 0) {
        // 未配置清单时不进入预检，也不创建运行记录；allowMissing 不能绕过这里。
        const problem = curatedConfigProblem(missing)
        throw ctx.error(2011, problem.message, { mode: 'curated', problems: [problem] })
      }
      const preflight = curatedPreflight(settings)
      if (!preflight.ready && input.allowMissing !== true) {
        throw ctx.error(2011, 'curated 回归预检未通过', {
          mode: 'curated',
          problems: preflight.problems,
        })
      }
      if (!preflight.playwright.bin) {
        throw ctx.error(2011, 'curated 回归未找到 Playwright', {
          mode: 'curated',
          problems: preflight.problems,
        })
      }
      const seedFiles = [
        ...settings.seedScripts.map((name) => resolveSeedScript(settings.specDir, name)),
        text(config.agentSeedSpec) ? path.resolve(text(config.agentSeedSpec)) : '',
        settings.specDir ? path.join(settings.specDir, 'seed.spec.ts') : '',
        path.join(workspaceDir(), 'tests', 'e2e', 'seed.spec.ts'),
        text(config.fixturesPath) ? path.resolve(text(config.fixturesPath)) : '',
      ]
      const curatedSeedHash = computeSeedHash(seedFiles)
      const targetUrl = text(input.targetUrl) || text(config.targetUrl)
      const title = 'Curated 回归'
      const subjectKey = `curated:${curatedProjectKey()}`
      const id = `sc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      const run = {
        id,
        kind: 'curated',
        groupId: '',
        regressionName: text(input.name),
        status: 'queued',
        subject: { kind: 'curated', key: subjectKey, title },
        subjectKey,
        requirementId: '',
        requirementCode: '',
        taskKey: '',
        taskTitle: title,
        outline: settings.specs.join(' + '),
        testVersion: `curated-${testVersionStamp()}`,
        stateKey: '',
        stage: 'execute',
        paused: false,
        nextStage: '',
        resumed: false,
        failedTests: [],
        caseResults: [],
        fixtures: curatedSeedHash
          ? { seedHash: curatedSeedHash, registryHash: '', mutatedReadOnly: [] }
          : null,
        statePath: '',
        input: {
          outline: settings.specs.join(' + '),
          targetUrl,
          noRun: input.noRun === true,
          mode: 'curated',
        },
        targetUrl,
        noRun: input.noRun === true,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        durationMs: null,
        exitCode: null,
        scriptPath: settings.specDir,
        error: null,
        logs: '',
        stdout: '',
        attempt: 0,
        specEnvWarning: preflight.specEnvWarning,
      }
      runs.set(id, run)
      prune()
      if (run.noRun) {
        appendLog(run, curatedPreflightLog(preflight))
        appendLog(run, '\n[scenario-copilot] noRun=true：仅预检，不执行浏览器用例\n')
        finish(run, 'succeeded', 0, null)
        return run
      }
      persist()
      generationQueue.enqueue({
        id,
        kind: 'curated',
        label: title,
        start: () =>
          prepareCuratedRun(run, preflight).then((ready) =>
            ready ? launchCuratedRun(run, preflight, settings) : null,
          ),
        maxAttempts: 1,
      })
      return run
    }

    function runCuratedSeedScript(run, script) {
      return new Promise((resolve) => {
        const command = buildSeedScriptCommand(script.path)
        run.status = 'running'
        run.launchedAt = run.launchedAt || new Date().toISOString()
        appendLog(run, `$ ${[command.file, ...command.args].join(' ')}\n`)
        const child = spawn(command.file, command.args, {
          cwd: command.cwd,
          env: curatedEnv(run),
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        children.set(run.id, child)
        const timer = setTimeout(() => {
          appendLog(run, `\n[scenario-copilot] 初始化脚本超时 ${config.timeoutMs}ms，终止进程\n`)
          child.kill('SIGTERM')
        }, config.timeoutMs)
        timer.unref?.()
        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        child.stdout.on('data', (chunk) => appendLog(run, chunk))
        child.stderr.on('data', (chunk) => appendLog(run, chunk))
        let settled = false
        const done = (result) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(result)
        }
        child.on('error', (error) => {
          appendLog(run, `\n[scenario-copilot] 初始化脚本启动失败: ${error.message}\n`)
          finish(
            run,
            'failed',
            null,
            `curated 初始化脚本启动失败（${path.basename(script.path)}）: ${error.message}`,
          )
          done({ ok: false })
        })
        child.on('close', (code, signal) => {
          if (run.cancelRequested) {
            finish(run, 'cancelled', code, null)
            done({ ok: false })
            return
          }
          if (code === 0) {
            appendLog(run, `\n[scenario-copilot] 初始化脚本完成: ${path.basename(script.path)}\n`)
            done({ ok: true })
            return
          }
          appendLog(
            run,
            `\n[scenario-copilot] 初始化脚本失败: ${path.basename(script.path)} 退出码 ${code ?? signal}\n`,
          )
          finish(
            run,
            'failed',
            code,
            `curated 初始化脚本失败（${path.basename(script.path)}，退出码 ${code ?? signal}）`,
          )
          done({ ok: false })
        })
      })
    }

    async function prepareCuratedRun(run, preflight) {
      for (const script of preflight.seedScripts || []) {
        // 脚本之间的空档里被取消时不再启动下一个脚本或 Playwright。
        if (run.cancelRequested) {
          finish(run, 'cancelled', null, null)
          return false
        }
        if (!script.present) {
          finish(run, 'failed', null, `curated 初始化脚本缺失: ${script.name}`)
          return false
        }
        const prepared = await runCuratedSeedScript(run, script)
        if (!prepared.ok) return false
      }
      if (run.cancelRequested) {
        finish(run, 'cancelled', null, null)
        return false
      }
      return true
    }

    function launchCuratedRun(run, preflight, settings) {
      return new Promise((resolve) => {
        const command = buildCuratedCommand({
          bin: preflight.playwright.bin,
          specDir: preflight.specDir,
          specs: settings.specs,
          configPath: preflight.playwright.configPath,
        })
        run.status = 'running'
        run.launchedAt = run.launchedAt || new Date().toISOString()
        appendLog(run, `$ ${[command.file, ...command.args].join(' ')}\n`)
        const child = spawn(command.file, command.args, {
          cwd: command.cwd,
          env: curatedEnv(run),
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        children.set(run.id, child)
        const timer = setTimeout(() => {
          appendLog(run, `\n[scenario-copilot] 超时 ${config.timeoutMs}ms，终止进程\n`)
          child.kill('SIGTERM')
        }, config.timeoutMs)
        timer.unref?.()
        // JSON reporter 只走 stdout：单独收集，避免被 stderr 日志混进 JSON。
        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        child.stdout.on('data', (chunk) => {
          run.stdout = tail(run.stdout + String(chunk))
          appendLog(run, chunk)
        })
        child.stderr.on('data', (chunk) => appendLog(run, chunk))
        child.on('error', (error) => {
          clearTimeout(timer)
          if (run.status !== 'running') {
            resolve(null)
            return
          }
          appendLog(run, `\n[scenario-copilot] 启动失败: ${error.message}\n`)
          finish(run, 'failed', null, error.message)
          resolve(null)
        })
        child.on('close', (code, signal) => {
          clearTimeout(timer)
          if (run.status !== 'running') {
            resolve(null)
            return
          }
          const parsed = parsePlaywrightJson(run.stdout)
          if (parsed) {
            run.caseResults = parsed.caseResults
            run.failedTests = parsed.failedTests
            run.stats = parsed.stats
          } else {
            appendLog(run, '\n[scenario-copilot] 未能解析 Playwright JSON reporter 输出\n')
          }
          if (code === 0) finish(run, 'succeeded', 0, null)
          else finish(run, 'failed', code, `playwright 退出码 ${code ?? signal}`)
          resolve(null)
        })
      })
    }

    function listRuns(params = {}) {
      const requirementIds = new Set(parseList(params.requirementIds || params.requirementId))
      const taskKeys = new Set(parseList(params.taskKeys || params.taskKey))
      const subjectKeys = new Set(parseList(params.subjectKeys || params.subjectKey))
      const statuses = new Set(parseList(params.status || params.statuses))
      const limit = Math.max(1, Math.min(200, Number(params.limit) || 50))
      return [...runs.values()]
        .filter((run) => {
          if (requirementIds.size && !requirementIds.has(run.requirementId)) return false
          if (taskKeys.size && !taskKeys.has(run.taskKey)) return false
          if (subjectKeys.size && !subjectKeys.has(run.subjectKey)) return false
          if (statuses.size && !statuses.has(run.status)) return false
          if (params.groupId && run.groupId !== params.groupId) return false
          return true
        })
        .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
        .slice(0, limit)
        // 门禁状态活在线性台账里（旧运行可能没有持久化 gate），列表读时现取。
        .map((run) => ({ ...summaryOf(run), gate: gateSnapshotFor(run) }))
    }

    const ACP_OK_TTL_MS = 60_000
    const ACP_FAIL_TTL_MS = 30_000
    let acpProbe = { checked: false, ok: false, expiresAt: 0 }

    async function probeAcpDispatch() {
      const now = Date.now()
      if (acpProbe.checked && now < acpProbe.expiresAt) {
        return acpProbe.ok
      }
      try {
        await ctx.capabilities.call('acp.dispatch', 'status.get', {}, { timeoutMs: 1000 })
        acpProbe = { checked: true, ok: true, expiresAt: now + ACP_OK_TTL_MS }
      } catch {
        acpProbe = { checked: true, ok: false, expiresAt: now + ACP_FAIL_TTL_MS }
      }
      return acpProbe.ok
    }

    /** 运行、大纲生成与面板设置共用一套引擎判定：默认 agent-mcp（ACP 未就绪且有 CLI 时回退 legacy-cli）。 */
    function resolveEffectiveEngine(input = {}, hasAcp = false) {
      if (text(input?.engine)) return engineOf(config, input)
      if (normalizeEngineName(config.engine) === 'legacy-cli') {
        return !cliEntry() && hasAcp ? 'agent-mcp' : 'legacy-cli'
      }
      return hasAcp ? 'agent-mcp' : cliEntry() ? 'legacy-cli' : 'agent-mcp'
    }

    async function defaultsResult() {
      const hasAcp = await probeAcpDispatch()
      const effectiveEngine = resolveEffectiveEngine({}, hasAcp)
      return {
        orgName: config.orgName,
        hasCredentials: Boolean(config.username && config.password),
        defaultOutline: config.defaultOutline,
        targetUrl: config.targetUrl,
        workspace: workspaceDir(),
        outputRoot: outputRoot(),
        outlines: listOutlines(config),
        engine: effectiveEngine,
        outlineEngine: effectiveEngine,
        canGenerateOutline:
          hasAcp || normalizeEngineName(config.engine) === 'agent-mcp' || Boolean(cliEntry()),
        canGenerateWithLlm: Boolean(cliEntry() && config.llmBaseUrl && config.llmModel),
        // 不在这里读盘跑完整预检（每次 boot 读一遍 curated 大纲代价高），预检走 GET /curated。
        canRunCurated: Boolean(
          resolvePlaywrightBin({
            configured: text(config.playwrightBin),
            specDir: curatedSettings().specDir,
          }).bin,
        ),
      }
    }

    // 面板「配置」持久化的字段：密钥（llmApiKey/password）不进 store，只报是否存在。
    const SETTINGS_FIELDS = [
      'engine',
      'agentLabel',
      'agentE2eDir',
      'agentSeedSpec',
      'agentPollIntervalMs',
      'agentRunTimeoutMs',
      'agentMaxGenerateAttempts',
      'specAuditRegenerate',
      'agentCaseConcurrency',
      'agentBatchSize',
      'playwrightConfigPath',
      'scenarioRoot',
      'workspaceDir',
      'outlinesDir',
      'outputRoot',
      'targetUrl',
      'defaultOutline',
      'orgName',
      'username',
      'storageState',
      'knowledgePath',
      'llmBaseUrl',
      'llmModel',
      'llmApiKey',
      'password',
      'effort',
      'effortField',
      'timeoutMs',
      'testTimeoutMs',
      'workers',
      'outlineTimeoutMs',
      'genChunkCases',
      'maxHealingRetries',
      'maxTokens',
      'curatedOutlines',
      'curatedSpecs',
      'curatedSpecDir',
      'curatedSeedScripts',
      'playwrightBin',
      'maxConcurrentGenerations',
      'generationRetryAttempts',
      'generationRetryBaseMs',
      'llmRetries',
      'canonicalPack',
      'fixturesPath',
      'fixturesBaseUrl',
      'fixturesToken',
      'fixturesUsername',
      'fixturesPassword',
      'fixturesOrgId',
      'allowFixtureScripts',
      'gateGeneratedRatio',
      'gateGeneratedDelta',
      'curatedGateMinCases',
      'gateEvidenceTtlHours',
      'gateRequireSeedHash',
      'quarantineGreenRuns',
    ]
    const SECRET_FIELDS = ['llmApiKey', 'password', 'fixturesToken', 'fixturesPassword']

    async function settingsResult() {
      const hasAcp = await probeAcpDispatch()
      const effectiveEngine = resolveEffectiveEngine({}, hasAcp)
      const values = {}
      for (const field of SETTINGS_FIELDS) {
        if (SECRET_FIELDS.includes(field)) continue
        values[field] = config[field] ?? ''
      }
      return {
        values,
        hasSecret: {
          llmApiKey: Boolean(config.llmApiKey),
          password: Boolean(config.password),
          fixturesToken: Boolean(config.fixturesToken),
          fixturesPassword: Boolean(config.fixturesPassword),
        },
        effective: {
          engine: effectiveEngine,
          outlineEngine: effectiveEngine,
          agentLabel: text(config.agentLabel) || DEFAULT_AGENT,
          agentE2eDir: text(config.agentE2eDir),
          agentSeedSpec: text(config.agentSeedSpec),
          agentMaxGenerateAttempts: config.agentMaxGenerateAttempts,
          specAuditRegenerate: config.specAuditRegenerate === true,
          agentCaseConcurrency: config.agentCaseConcurrency,
          agentBatchSize: config.agentBatchSize,
          scenarioRoot: text(config.scenarioRoot),
          outlinesDir: text(config.outlinesDir),
          workspaceDir: workspaceDir(),
          outputRoot: outputRoot(),
          cliEntry: cliEntry(),
          canGenerateOutline:
            hasAcp || normalizeEngineName(config.engine) === 'agent-mcp' || Boolean(cliEntry()),
          canGenerateWithLlm: Boolean(cliEntry() && config.llmBaseUrl && config.llmModel),
          curatedSpecDir: curatedSettings().specDir,
          playwrightBin: curatedSettings().playwrightBin,
          maxConcurrentGenerations: config.maxConcurrentGenerations,
          generationRetryAttempts: config.generationRetryAttempts,
          // 门禁策略的生效值（归一化后），面板直接展示面门槛而不是原始输入。
          gate: gatePolicyView(),
        },
        updatedAt: settingsUpdatedAt,
      }
    }

    async function setSettings(input = {}) {
      const patch = {}
      for (const field of SETTINGS_FIELDS) {
        if (SECRET_FIELDS.includes(field)) continue
        if (!(field in input)) continue
        patch[field] = input[field] === null ? '' : input[field]
      }
      settings = { ...settings, ...patch }
      const updatedAt = new Date().toISOString()
      await ctx.store.set('settings', { config: settings, updatedAt })
      for (const name of SECRET_FIELDS) {
        const clearKey = `clear${name[0].toUpperCase()}${name.slice(1)}`
        const value = text(input[name])
        if (input[clearKey] === true) {
          await ctx.secrets.delete(`${PLUGIN_ID}/${name}`).catch(() => false)
          secretValues[name] = ''
        } else if (value) {
          await ctx.secrets.set(`${PLUGIN_ID}/${name}`, value)
          secretValues[name] = value
        }
      }
      Object.assign(config, buildConfig())
      // 并发与重试参数即时生效，不需要重启插件。
      generationQueue.setConcurrency(config.maxConcurrentGenerations)
      generationQueue.setRetry({
        attempts: config.generationRetryAttempts,
        baseMs: config.generationRetryBaseMs,
      })
      settingsUpdatedAt = updatedAt
      return await settingsResult()
    }

    async function bindingsResult(params = {}) {
      const keys = parseList(params.subjectKeys || params.keys || params)
      const bindings = {}
      for (const key of keys) {
        const storageKey = key.startsWith('trellis:') ? key.slice('trellis:'.length) : key
        const value = await ctx.store.get(`binding:${storageKey}`).catch(() => null)
        if (value && typeof value === 'object') bindings[key] = value
      }
      return { bindings }
    }

    async function advanceGroup(groupId) {
      const group = groups.get(groupId)
      if (!group || group.finishedAt) return
      if (group.cancelRequested) {
        finishGroup(group, 'cancelled')
        return
      }
      while (group.index < group.subjects.length) {
        if (group.cancelRequested) {
          finishGroup(group, 'cancelled')
          return
        }
        const item = group.subjects[group.index++]
        group.status = 'running'
        group.startedAt = group.startedAt || new Date().toISOString()
        try {
          const run = await startRun({
            ...item,
            groupId: group.id,
            regressionName: group.name,
            outline: text(item.outline) || group.outline,
            targetUrl: text(item.targetUrl) || undefined,
            noRun: group.noRun,
          })
          group.runIds.push(run.id)
          group.currentRunId = run.id
          persist()
          return
        } catch (error) {
          group.errors.push({ subject: item, error: error.message })
          persist()
        }
      }
      const childrenRuns = group.runIds.map((id) => runs.get(id)).filter(Boolean)
      // paused / 实验态子运行不算成功：组终态与子运行质量保持一致。
      const derived = groupStatus(childrenRuns)
      let finalStatus = derived
      if (group.errors.length > 0) {
        finalStatus =
          childrenRuns.length === 0 ? 'failed' : derived === 'succeeded' ? 'partial' : derived
      }
      finishGroup(group, finalStatus)
    }

    function finishGroup(group, status) {
      group.status = status
      group.finishedAt = new Date().toISOString()
      group.currentRunId = null
      persist()
      ctx.events
        .publish('scenario-copilot/regression.finished', groupSummary(group))
        .catch(() => {})
    }

    async function startRegression(input = {}) {
      if (text(input.mode) === 'curated') {
        const run = startCuratedRun(input)
        return { mode: 'curated', run: summaryOf(run) }
      }
      const subjects = Array.isArray(input.subjects)
        ? input.subjects.filter((item) => item && typeof item === 'object')
        : []
      if (!subjects.length) throw ctx.error(2006, '回归任务至少需要一个测试对象')
      const preflight = await regressionPreflight({
        subjects: subjects.map((item) => ({
          ...item,
          outline: text(item.outline) || text(input.outline),
        })),
      })
      if (!preflight.ready && input.allowMissing !== true) {
        throw ctx.error(2011, '回归预检未通过', { missing: preflight.missing })
      }
      const group = {
        id: `rg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: text(input.name) || `回归 ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
        status: 'queued',
        subjects,
        index: 0,
        runIds: [],
        errors: [],
        currentRunId: null,
        outline: text(input.outline),
        noRun: input.noRun,
        createdAt: new Date().toISOString(),
        startedAt: null,
        finishedAt: null,
      }
      groups.set(group.id, group)
      persist()
      ctx.events.publish('scenario-copilot/regression.started', groupSummary(group)).catch(() => {})
      await advanceGroup(group.id)
      return groupSummary(group)
    }

    async function getRegression(id) {
      const group = groups.get(text(id))
      if (!group) throw ctx.error(2004, '回归任务不存在')
      return groupSummary(group)
    }

    async function cancelRegression(id) {
      const group = groups.get(text(id))
      if (!group) throw ctx.error(2004, '回归任务不存在')
      group.cancelRequested = true
      const child = group.currentRunId ? children.get(group.currentRunId) : null
      if (child) child.kill('SIGTERM')
      if (!child) finishGroup(group, 'cancelled')
      return groupSummary(group)
    }

    function cancelRun(id) {
      const key = text(id)
      const child = children.get(key)
      const run = runs.get(key)
      if (!run) throw ctx.error(2004, '运行记录不存在')
      // 排队中/等待重试的运行没有子进程：直接从队列移除并落终态。
      if (!child && ['queued', 'retrying'].includes(run.status)) {
        run.cancelRequested = true
        generationQueue.cancel(key)
        finish(run, 'cancelled', null, null)
        return { cancelled: true, status: run.status }
      }
      // agent-mcp：只取消该 run 当前正在执行的 ACP 会话，不波及其他并发任务。
      if (!child && run.engine === 'agent-mcp') {
        // 先落终态再取消会话：finish 只接受 queued/running/retrying，
        // 提前把 status 改成 cancelled 会让收尾逻辑直接 return。
        run.cancelRequested = true
        appendLog(run, '\n[scenario-copilot] 已请求取消 Agent 会话\n')
        finish(run, 'cancelled', null, null)
        void cancelAgentRun(run).catch(() => {})
        return { cancelled: true, status: run.status }
      }
      if (!child) return { cancelled: false, status: run.status }
      // 标记后 kill：close 回调仍会走到 finish，那里据此把终态定成 cancelled。
      run.cancelRequested = true
      child.kill('SIGTERM')
      appendLog(run, '\n[scenario-copilot] 已请求取消\n')
      return { cancelled: true, status: run.status }
    }

    function cliEntry() {
      const root = findCliRoot(scenarioRootCandidates())
      return root ? path.join(root, 'dist', 'bin', 'scenario-copilot.js') : ''
    }

    function outlineEnv() {
      // env 组装收敛在 legacy-cli 引擎适配器，scenario.js 不再直接拼 LLM/canonical 变量。
      return buildOutlineEnv({ config })
    }

    // 生成大纲只读 stdout：CLI 的日志一律走 stderr，--json 输出才是协议。
    function runCliJson(args, timeoutMs) {
      return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, args, {
          // CLI 以包根目录为 cwd，和 pipeline 运行的约定保持一致
          cwd: path.dirname(path.dirname(path.dirname(args[0]))),
          env: outlineEnv(),
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let stdout = ''
        let stderr = ''
        const timer = setTimeout(() => {
          child.kill('SIGTERM')
        }, timeoutMs)
        timer.unref?.()
        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        child.stdout.on('data', (chunk) => {
          stdout += chunk
        })
        child.stderr.on('data', (chunk) => {
          stderr += chunk
        })
        child.on('error', (error) => {
          clearTimeout(timer)
          reject(error)
        })
        child.on('close', (code, signal) => {
          clearTimeout(timer)
          if (code !== 0) {
            reject(new Error(text(stderr) || `scenario-copilot 退出码 ${code ?? signal}`))
            return
          }
          resolve(stdout)
        })
      })
    }

    async function loadTaskOutlineContext(taskKey) {
      const key = text(taskKey)
      if (!key) return null
      const task = await ctx.tasks.get({ taskKey: key }).catch(() => null)
      if (!task) return null
      const projectPath = text(task.projectPath)
      const relativeDir = text(task.relativeDir)
      const meta = task.meta && typeof task.meta === 'object' ? task.meta : {}
      const { requirementId, requirementCode } = taskRequirementRef(task)
      const route =
        text(meta.route) ||
        text(meta.targetRoute) ||
        text(meta.scenarioCopilot?.route) ||
        text(meta.scenario?.route)
      const targetUrl = taskTarget(task)
      return {
        title: text(task.title),
        requirementText: readTaskOutlineFiles(projectPath, relativeDir, task),
        requirementId,
        requirementCode,
        route,
        targetUrl,
      }
    }

    async function generateOutline(input = {}) {
      let mergedInput = input
      if (
        text(input.taskKey) &&
        (!text(input.requirementText) || !text(input.requirementId) || !text(input.requirementCode))
      ) {
        const taskCtx = await loadTaskOutlineContext(input.taskKey)
        if (taskCtx) {
          mergedInput = {
            ...input,
            title: text(input.title) || taskCtx.title,
            requirementText: text(input.requirementText) || taskCtx.requirementText,
            requirementId: text(input.requirementId) || taskCtx.requirementId,
            requirementCode: text(input.requirementCode) || taskCtx.requirementCode,
            targetRoute: text(input.targetRoute) || taskCtx.route,
            targetUrl: text(input.targetUrl) || taskCtx.targetUrl,
          }
        }
      }
      const hasAcp = !text(mergedInput.engine) ? await probeAcpDispatch() : false
      if (resolveEffectiveEngine(mergedInput, hasAcp) === 'agent-mcp') {
        return generateAgentOutline(mergedInput)
      }
      const cliPath = cliEntry()
      if (!cliPath) {
        throw ctx.error(2005, '未找到 scenario-copilot CLI，请检查配置 scenarioRoot 并先构建 dist')
      }
      let tempDir = ''
      try {
        const requirementText = String(mergedInput.requirementText ?? '').trim()
        let inputFile = ''
        if (requirementText) {
          tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scenario-outline-'))
          inputFile = path.join(tempDir, 'requirement.md')
          fs.writeFileSync(inputFile, requirementText, 'utf8')
        }
        // 用例数不再硬压到 8 个：上限交给 CLI 统一收敛（1–50）。
        const args = buildOutlineArgs({
          cliPath,
          inputFile,
          title: text(mergedInput.title),
          notes: text(mergedInput.notes),
          requirementId: text(mergedInput.requirementId),
          targetRoute: text(mergedInput.targetRoute),
          knowledgePath: text(config.knowledgePath),
          caseCount: Number(mergedInput.caseCount),
        })
        const stdout = await runCliJson(args, config.outlineTimeoutMs)
        const start = stdout.indexOf('{')
        if (start < 0) throw new Error('scenario-copilot 未返回 JSON')
        const parsed = JSON.parse(stdout.slice(start))
        const content = String(parsed.content ?? '')
        const validation = content
          ? outlineValidationFor({ content, route: text(input.targetRoute) })
          : { warnings: [], issues: [], blocked: false }
        return {
          title: text(parsed.title),
          content,
          cases: Number(parsed.cases) || 0,
          steps: Number(parsed.steps) || 0,
          warnings: [
            ...(Array.isArray(parsed.warnings) ? parsed.warnings : []),
            ...validation.warnings,
          ],
          outlineIssues: validation.issues,
          outlineBlocked: validation.blocked,
        }
      } catch (error) {
        // CLI 的 stderr 已经带「大纲生成失败：」前缀，这里去掉避免重复
        const message = String(error.message || '').replace(/^大纲生成失败[:：]\s*/, '')
        throw ctx.error(2006, `大纲生成失败: ${message}`)
      } finally {
        if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
      }
    }

    // 大纲生成是长任务（单次 LLM 调用 30s~2min），宿主对 http/request 的超时是 30s，
    // 面板直接等待必然超时。这里改成「先返回任务号，再轮询」，每次请求都很短。
    const outlineJobs = new Map()
    const OUTLINE_JOB_TTL_MS = 30 * 60 * 1000
    const OUTLINE_JOB_LIMIT = 20

    function pruneOutlineJobs(now = Date.now()) {
      // TTL 只对已结束的任务生效：排队/运行中/等待重试的任务不能被淘汰。
      for (const [id, job] of outlineJobs) {
        if (!['done', 'failed', 'cancelled'].includes(job.state)) continue
        if (now - Date.parse(job.finishedAt || job.startedAt) > OUTLINE_JOB_TTL_MS) {
          outlineJobs.delete(id)
        }
      }
      if (outlineJobs.size <= OUTLINE_JOB_LIMIT) return
      const terminal = [...outlineJobs.entries()].filter(([, job]) =>
        ['done', 'failed', 'cancelled'].includes(job.state),
      )
      for (const [id] of terminal) {
        if (outlineJobs.size <= OUTLINE_JOB_LIMIT) break
        outlineJobs.delete(id)
      }
    }

    function startOutlineJob(input = {}) {
      pruneOutlineJobs()
      const id = `og-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      const job = {
        id,
        state: 'queued',
        startedAt: new Date().toISOString(),
        requirementId: text(input.requirementId),
        attempt: 0,
        maxAttempts: 1 + config.generationRetryAttempts,
        nextRetryAt: '',
        errorCode: '',
        queuePosition: 0,
      }
      outlineJobs.set(id, job)
      // 大纲生成与 pipeline 共用信号量：并发默认 1，第二个任务排队而不是同时打 LLM。
      generationQueue.enqueue({
        id,
        kind: 'outline',
        label: text(input.title) || '生成大纲',
        maxAttempts: 1 + config.generationRetryAttempts,
        start: async () => {
          const result = await generateOutline(input)
          job.result = result
          return result
        },
      })
      return {
        id: job.id,
        state: job.state,
        startedAt: job.startedAt,
        queuePosition: job.queuePosition,
      }
    }

    function outlineJobResult(id) {
      const job = outlineJobs.get(text(id))
      if (!job) throw ctx.error(2015, '大纲生成任务不存在或已过期')
      return {
        id: job.id,
        state: job.state,
        startedAt: job.startedAt,
        finishedAt: job.finishedAt || '',
        result: job.result || null,
        error: job.error || '',
        attempt: job.attempt,
        maxAttempts: job.maxAttempts,
        nextRetryAt: job.nextRetryAt || '',
        errorCode: job.errorCode || '',
        queuePosition: job.queuePosition || 0,
      }
    }

    function saveOutline(input = {}) {
      const directory = outlineDirOf(config)
      if (!directory) throw ctx.error(2002, '未配置 outlinesDir（测试大纲目录）')
      fs.mkdirSync(directory, { recursive: true })
      const content = String(input.content ?? '')
        .replace(/\r\n/g, '\n')
        .trim()
      if (!content) throw ctx.error(2007, '大纲内容为空')
      const heading = /^#\s+(.+)$/m.exec(content)
      if (!heading) throw ctx.error(2008, '大纲缺少一级标题（# 标题）')
      const title = heading[1].trim()
      let name =
        path
          .basename(text(input.name) || `${slugify(title)}.md`)
          .replace(/[\\/:*?"<>|]+/g, '-')
          .trim() || `${slugify(title)}.md`
      if (!/\.(md|txt)$/i.test(name)) name = `${name}.md`
      const full = path.join(directory, name)
      if (!full.startsWith(directory + path.sep)) throw ctx.error(2010, '文件名不合法')
      if (fs.existsSync(full) && input.overwrite === false) {
        throw ctx.error(2009, `大纲已存在: ${name}`)
      }
      const normalized = content.endsWith('\n') ? content : `${content}\n`
      fs.writeFileSync(full, normalized, 'utf8')
      const manifest = readManifest(config)
      const previous =
        manifest.outlines[name] && typeof manifest.outlines[name] === 'object'
          ? manifest.outlines[name]
          : {}
      const now = new Date().toISOString()
      const next = { ...previous }
      if (input.scope !== undefined) next.scope = input.scope
      if (input.requirementIds !== undefined) next.requirementIds = input.requirementIds
      if (input.requirementCodes !== undefined) next.requirementCodes = input.requirementCodes
      if (input.taskKeys !== undefined) next.taskKeys = input.taskKeys
      if (input.route !== undefined) next.route = input.route
      if (input.source !== undefined) next.source = input.source
      if (input.status !== undefined) next.status = input.status
      if (input.prdCoverage !== undefined) next.prdCoverage = input.prdCoverage
      const meta = normalizeOutlineMeta(
        {
          ...next,
          title,
          createdAt: text(previous.createdAt) || now,
          updatedAt: now,
          contentHash: outlineHash(normalized),
        },
        name,
      )
      manifest.outlines[name] = meta
      writeManifest(config, manifest)
      const validation = outlineValidationFor({ content: normalized, route: meta.route })
      return {
        name,
        title,
        size: fs.statSync(full).size,
        outline: { name, ...meta },
        outlines: listOutlines(config, manifest),
        warnings: validation.warnings,
        outlineIssues: validation.issues,
        outlineBlocked: validation.blocked,
      }
    }

    function associateOutline(input = {}) {
      const directory = outlineDirOf(config)
      if (!directory) throw ctx.error(2002, '未配置 outlinesDir（测试大纲目录）')
      const name = path.basename(text(input.name))
      if (!name || !/\.(md|txt)$/i.test(name)) throw ctx.error(2010, '文件名不合法')
      const full = path.join(directory, name)
      if (!fs.existsSync(full)) throw ctx.error(2002, `测试大纲不存在: ${name}`)
      const manifest = readManifest(config)
      const previous =
        manifest.outlines[name] && typeof manifest.outlines[name] === 'object'
          ? manifest.outlines[name]
          : {}
      const now = new Date().toISOString()
      const next = { ...previous }
      if (input.scope !== undefined) next.scope = input.scope
      if (input.route !== undefined) next.route = input.route
      if (input.source !== undefined) next.source = input.source
      if (input.status !== undefined) next.status = input.status
      const merge = input.mode !== 'replace'
      for (const key of ['requirementIds', 'requirementCodes', 'taskKeys']) {
        if (input[key] === undefined) continue
        next[key] = merge
          ? [...new Set([...parseList(previous[key]), ...parseList(input[key])])]
          : parseList(input[key])
      }
      const meta = normalizeOutlineMeta(
        {
          ...next,
          title: text(previous.title) || outlineStem(name),
          createdAt: text(previous.createdAt) || now,
          updatedAt: now,
          contentHash: outlineHash(fs.readFileSync(full, 'utf8')),
        },
        name,
      )
      manifest.outlines[name] = meta
      writeManifest(config, manifest)
      return { outline: { name, ...meta }, outlines: listOutlines(config, manifest) }
    }

    async function resumeRun(input = {}) {
      const run = runs.get(text(input.id))
      if (!run) throw ctx.error(2004, '运行记录不存在')
      if (run.kind === 'curated') throw ctx.error(2014, 'curated 回归不支持续跑')
      if (['running', 'queued', 'retrying'].includes(run.status)) {
        throw ctx.error(2011, '运行尚未结束，不能续跑')
      }
      if (!run.input?.taskKey && !run.input?.requirementId) {
        throw ctx.error(2014, '该运行缺少原始任务信息（插件升级前创建），请重新发起测试')
      }
      const action = ['next', 'only-failed', 'regenerate', 'cases'].includes(text(input.action))
        ? text(input.action)
        : 'next'
      if (action === 'next' && !run.paused) throw ctx.error(2012, '该运行没有待继续的阶段')
      const failedCaseIds = []
      if (run.engine === 'agent-mcp') {
        for (const item of run.casePlan?.cases || []) {
          if (item.state === 'failed') failedCaseIds.push(item.id)
        }
        for (const title of run.failedTests || []) {
          const matched = /\b(CASE-\d+)\b/i.exec(String(title))
          if (matched) failedCaseIds.push(matched[1].toUpperCase())
        }
        for (const item of run.caseResults || []) {
          if (item.status !== 'failed' && item.status !== 'timedOut') continue
          const matched = /\b(CASE-\d+)\b/i.exec(String(item.title || ''))
          if (matched) failedCaseIds.push(matched[1].toUpperCase())
        }
      }
      const uniqueFailedCaseIds = [...new Set(failedCaseIds)]
      if (action === 'only-failed') {
        if (!(run.failedTests || []).length && !uniqueFailedCaseIds.length) {
          throw ctx.error(2013, '上一次运行没有失败用例')
        }
        if (run.engine === 'agent-mcp' && !uniqueFailedCaseIds.length) {
          throw ctx.error(
            2013,
            '未能从失败记录中识别出对应的 CASE 编号，请改用按用例重跑或全量重跑',
          )
        }
      }
      const caseIndexes = parseList(input.caseIndexes || input.onlyCases)
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value > 0)
      if (action === 'cases' && !caseIndexes.length) {
        throw ctx.error(2014, '请指定要重跑的用例编号')
      }
      const stage =
        action === 'next' ? run.nextStage : action === 'cases' ? 'execute' : run.stage || 'execute'
      if (!stage) throw ctx.error(2012, '没有可继续的阶段')
      const base = run.input && typeof run.input === 'object' ? run.input : {}
      const next = await startRun({
        ...base,
        // 续跑时允许表单重新提供凭据；不落库，只透传给本次进程
        username: text(input.username),
        password: text(input.password),
        orgName: text(input.orgName) || base.orgName,
        stage,
        resume: action !== 'regenerate',
        regenerate: action === 'regenerate',
        onlyFailed: action === 'only-failed',
        ...(uniqueFailedCaseIds.length ? { failedCaseIds: uniqueFailedCaseIds } : {}),
        // 用例级重跑：只跑指定用例，其余用例的脚本与状态保持不变
        onlyCases: action === 'cases' ? caseIndexes : undefined,
      })
      return summaryOf(next)
    }

    const {
      startAgentRun,
      healRun,
      startHealJob,
      healJobResult,
      generateAgentOutline,
      cancelAgentRun,
      dispose: disposeAgentRunner,
    } = createAgentRunner({
      ctx,
      config,
      runs,
      children,
      generationQueue,
      gateBook,
      workspaceDir,
      outputRoot,
      outlineDirOf,
      outlineStem,
      slugify,
      testVersionStamp,
      text,
      tail,
      taskNumbers,
      requirementNumbers,
      bindingStorageKey,
      appendLog,
      finish,
      persist,
      prune,
      curatedEnv,
      gateSnapshotFor,
      withRunReport,
      saveOutline,
      recomputeRunQuality,
    })

    registerRoutes(ctx, {
      ASSETS, fs, path, PANEL_DIR, defaultsResult, listOutlines, config, generateOutline,
      saveOutline, resolveBatch, associateOutline, listBindings, listRuns, maxRuns, startRun,
      summaryOf, runs, text, taskRequirementRef, cancelRun, resumeRun, healRun, startHealJob, healJobResult, groups, groupSummary, startRegression,
      getRegression, cancelRegression, regressionPreflight, settingsResult, setSettings,
      startOutlineJob, outlineJobResult, curatedPreflightResult, startCuratedRun,
      generationQueue, gateApi,
    })
    ctx.capabilities.register('scenario.copilot', {
      'defaults.get': async () => defaultsResult(),
      'bindings.get': async (params) => bindingsResult(params),
      'runs.list': async (params) => ({ runs: listRuns(params) }),
      'runs.get': async (params) => {
        const run = runs.get(text(params?.id))
        if (!run) throw ctx.error(2004, '运行记录不存在')
        return { ...summaryOf(run), logs: run.logs }
      },
      'runs.start': async (params) => summaryOf(await startRun(params)),
      'runs.cancel': async (params) => cancelRun(params?.id),
      'runs.resume': async (params) => resumeRun(params),
      'runs.heal': async (params) => healRun(params),
      'regressions.start': async (params) => startRegression(params),
      'regressions.get': async (params) => getRegression(params?.id),
      'regressions.cancel': async (params) => cancelRegression(params?.id),
      'regressions.preflight': async (params) => regressionPreflight(params),
      'outlines.list': async () => ({ outlines: listOutlines(config) }),
      'outlines.generate': async (params) => generateOutline(params),
      'outlines.save': async (params) => saveOutline(params),
      'outlines.resolve': async (params) => resolveBatch(params),
      'outlines.associate': async (params) => associateOutline(params),
      'gates.list': async () => gateApi.list(),
      'gates.get': async (params) => gateApi.get(params?.subject),
      'gates.review': async (params) => gateApi.review(params),
      'gates.promote': async (params) => gateApi.promote(params),
      'gates.rollback': async (params) => gateApi.rollback(params),
      'gates.evaluate': async (params) => gateApi.evaluate(params),
    })

    ctx.effect(() => {
      generationQueue.dispose()
      for (const child of children.values()) child.kill('SIGTERM')
      children.clear()
      // MCP / Agent 会话进程由 acp.dispatch 托管，插件停止时同步取消，避免泄漏。
      void disposeAgentRunner().catch(() => {})
    })

}
