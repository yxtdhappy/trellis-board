/**
 * legacy-cli 引擎：把 mom-cli/packages/scenario-copilot CLI 的调用契约（argv / env / 根目录探测）
 * 收敛到一处，scenario.js 不再直接拼 CLI 参数与 env。
 *
 * 该引擎已按方案冻结：不再向 mom-cli 盲生成链路新增规则，这里只做参数搬运。
 */
import fs from 'node:fs'
import path from 'node:path'

function text(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

export function canonicalEnv(canonicalPack = '') {
  const pack = text(canonicalPack)
  if (!pack) return { MOM_CANONICAL_HELPERS: 'none', MOM_CANONICAL_PACK: 'core' }
  return { MOM_CANONICAL_PACK: pack, MOM_CANONICAL_HELPERS: 'canonical' }
}

function parseList(value) {
  if (Array.isArray(value)) {
    return value.map((item) => text(item == null ? '' : String(item))).filter(Boolean)
  }
  return text(value == null ? '' : String(value))
    .split(/[\s,，;；]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

/** 在候选目录中找已构建的 scenario-copilot CLI。 */
export function findCliRoot(candidates = []) {
  return candidates.find((candidate) =>
    fs.existsSync(path.join(candidate, 'dist', 'bin', 'scenario-copilot.js')),
  )
}

function pushOptionalArgs(args, { knowledgePath, fixturesPath, allowFixtureScripts, config, input }) {
  if (knowledgePath && fs.existsSync(knowledgePath)) {
    if (/\.json$/i.test(knowledgePath)) args.push('--app-contract', knowledgePath)
    else args.push('--knowledge', knowledgePath)
  }
  args.push('--max-healing', String(Number(config.maxHealingRetries ?? 1)))
  if (fixturesPath) {
    args.push('--fixtures', path.resolve(fixturesPath))
    if (allowFixtureScripts === true) args.push('--allow-fixture-scripts')
  }
  if (input.resume === true) args.push('--resume')
  if (input.regenerate === true) args.push('--regenerate')
  if (input.onlyFailed === true) args.push('--only-failed')
  const onlyCases = parseList(input.onlyCases || input.caseIndexes)
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0)
  if (onlyCases.length) args.push('--only-cases', onlyCases.join(','))
  if (text(input.grep)) args.push('--grep', text(input.grep))
}

/**
 * pipeline 子命令 argv（首个元素是 cliPath，便于 spawn(process.execPath, args)）。
 * 逐项对应 startRun 原先内联拼装的参数，保持字节级一致以免破坏既有契约测试。
 */
export function buildPipelineArgs({
  cliPath,
  outlinePath,
  targetUrl,
  workspace,
  specDir,
  scriptPath,
  stateKey,
  stage,
  knowledgePath = '',
  fixturesPath = '',
  allowFixtureScripts = false,
  config = {},
  input = {},
  noRun = false,
}) {
  const args = [
    cliPath,
    'pipeline',
    '--outline',
    outlinePath,
    '--api-url',
    targetUrl,
    '--workspace',
    workspace,
    '--spec-dir',
    specDir,
    '--output',
    scriptPath,
    '--state-key',
    stateKey,
    '--stop-after',
    stage,
  ]
  pushOptionalArgs(args, {
    knowledgePath,
    fixturesPath,
    allowFixtureScripts,
    config,
    input,
  })
  // 用例级超时与并发：以前把流水线总预算（15 分钟）当成单用例超时。
  const testTimeout = Number(input.testTimeoutMs ?? config.testTimeoutMs)
  if (Number.isFinite(testTimeout) && testTimeout > 0) {
    args.push('--test-timeout', String(testTimeout))
  }
  const workers = Number(input.workers ?? config.workers)
  if (Number.isFinite(workers) && workers > 0) args.push('--workers', String(workers))
  if (noRun && stage === 'execute') args.push('--no-run')
  return args
}

/** outline 子命令 argv（首个元素是 cliPath）。 */
export function buildOutlineArgs({
  cliPath,
  inputFile = '',
  title = '',
  notes = '',
  requirementId = '',
  targetRoute = '',
  knowledgePath = '',
  caseCount = 0,
}) {
  const args = [cliPath, 'outline', '--json']
  if (inputFile) args.push('--input', inputFile)
  if (title) args.push('--title', title.slice(0, 120))
  if (notes) args.push('--text', notes.slice(0, 40_000))
  if (requirementId) args.push('--requirement-id', requirementId)
  if (targetRoute) args.push('--route', targetRoute)
  if (knowledgePath && fs.existsSync(knowledgePath)) args.push('--knowledge', knowledgePath)
  if (Number.isFinite(caseCount) && caseCount > 0) {
    args.push('--cases', String(Math.min(50, Math.round(caseCount))))
  }
  return args
}

/** pipeline 运行 env：业务目标 + LLM + canonical 开关，全部集中在这里。 */
export function buildPipelineEnv({
  baseEnv = process.env,
  config = {},
  targetUrl,
  username,
  password,
  orgName,
  momRoot,
  fixturesPath,
  fixtureToken = '',
}) {
  const env = {
    ...baseEnv,
    MOM_TARGET_URL: targetUrl,
    MOM_USERNAME: username,
    MOM_PASSWORD: password,
    MOM_ORG_NAME: orgName,
    NODE_PATH: [path.join(momRoot, 'node_modules'), baseEnv.NODE_PATH].filter(Boolean).join(path.delimiter),
    MOM_TEST_TIMEOUT: String(Math.min(config.timeoutMs, 120_000)),
  }
  if (config.storageState && fs.existsSync(config.storageState)) {
    env.MOM_STORAGE_STATE = config.storageState
  }
  if (fixturesPath) {
    env.MOM_FIXTURES = path.resolve(fixturesPath)
    if (config.fixturesBaseUrl) env.MOM_FIXTURE_BASE_URL = config.fixturesBaseUrl
    if (fixtureToken) env.MOM_TOKEN = fixtureToken
    if (config.allowFixtureScripts === true) env.MOM_ALLOW_FIXTURE_SCRIPTS = '1'
  }
  if (config.llmApiKey) env.MOM_LLM_API_KEY = config.llmApiKey
  if (config.llmBaseUrl) env.MOM_LLM_BASE_URL = config.llmBaseUrl
  if (config.llmModel) env.MOM_LLM_MODEL = config.llmModel
  if (config.maxTokens) env.MOM_LLM_MAX_TOKENS = String(config.maxTokens)
  if (config.effort) env.MOM_LLM_EFFORT = config.effort
  if (config.effortField) env.MOM_LLM_EFFORT_FIELD = config.effortField
  env.MOM_GEN_CHUNK_CASES = String(config.genChunkCases || 2)
  Object.assign(env, canonicalEnv(config.canonicalPack))
  env.MOM_LLM_RETRIES = String(config.llmRetries)
  env.MOM_LLM_RETRY_BASE_MS = String(config.generationRetryBaseMs)
  return env
}

/** outline 运行 env：只带 LLM 配置与 canonical 开关（大纲阶段不碰浏览器）。 */
export function buildOutlineEnv({ baseEnv = process.env, config = {} }) {
  const env = { ...baseEnv }
  if (config.llmApiKey) env.MOM_LLM_API_KEY = config.llmApiKey
  if (config.llmBaseUrl) env.MOM_LLM_BASE_URL = config.llmBaseUrl
  if (config.llmModel) env.MOM_LLM_MODEL = config.llmModel
  if (config.maxTokens) env.MOM_LLM_MAX_TOKENS = String(config.maxTokens)
  if (config.effort) env.MOM_LLM_EFFORT = config.effort
  if (config.effortField) env.MOM_LLM_EFFORT_FIELD = config.effortField
  env.MOM_GEN_CHUNK_CASES = String(config.genChunkCases || 2)
  Object.assign(env, canonicalEnv(config.canonicalPack))
  env.MOM_LLM_TIMEOUT = String(Math.round(config.outlineTimeoutMs / 1000))
  env.MOM_LLM_RETRIES = String(config.llmRetries)
  env.MOM_LLM_RETRY_BASE_MS = String(config.generationRetryBaseMs)
  return env
}
