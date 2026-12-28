/**
 * curated 回归：预检已配置的大纲 + 既有 curated spec，然后直接执行 Playwright。
 *
 * 与 Generate 入口的区别：这里不调用 CLI pipeline、不生成 spec，只跑配置里
 * 已维护的 spec，per-case 结果来自 Playwright 的 JSON reporter。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

// 大纲的覆盖映射有两种写法：`## 覆盖映射` 标题与 `> **覆盖映射**` 强调行。
const COVERAGE_MAP = /(?:^|\n)\s*(?:>+\s*)?(?:#{1,6}\s*)?\*{0,2}覆盖映射/
// 兼容旧大纲 `## 用例 N：` 与官方 Planner `### / #### CASE-NNN`。
const CASE_HEADING = /^#{2,6}\s*(?:CASE-\d+|用例)/gm
// curated spec 目前把目标地址与登录凭据写死在文件里（审计 R3）。
const HARDCODED_BASE = /const\s+BASE\s*=\s*['"`]https?:\/\//
const HARDCODED_CREDENTIALS = /\.first\(\)\.fill\(\s*['"][^'"]+['"]\s*\)/

const PLAYWRIGHT_CLI_CANDIDATES = [
  '@playwright/test/cli.js',
  '@playwright/test/cli',
  'playwright/cli.js',
  'playwright/cli',
]
const PLAYWRIGHT_CONFIGS = [
  'playwright.config.ts',
  'playwright.config.js',
  'playwright.config.mjs',
  'playwright.config.cjs',
]

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

/** 大纲形状：是否有覆盖映射、`### CASE-` 用例条数。 */
export function outlineShape(content) {
  const value = String(content ?? '')
  return {
    hasCoverageMap: COVERAGE_MAP.test(value),
    caseCount: (value.match(CASE_HEADING) || []).length,
  }
}

/**
 * Playwright 入口：显式配置优先，其次从 spec 目录解析 `@playwright/test/cli`。
 * 返回 `bin` 是可直接 spawn 的脚本路径（.js 时用 node 启动）。
 */
export function resolvePlaywrightBin({ configured = '', specDir = '' } = {}) {
  const explicit = String(configured ?? '').trim()
  if (explicit) {
    const bin = path.resolve(explicit)
    return fs.existsSync(bin) ? { bin, source: 'config' } : { bin: '', source: 'missing-config' }
  }
  if (!specDir) return { bin: '', source: 'missing' }
  let resolver
  try {
    resolver = createRequire(path.join(path.resolve(specDir), 'noop.js'))
  } catch {
    return { bin: '', source: 'missing' }
  }
  for (const id of PLAYWRIGHT_CLI_CANDIDATES) {
    try {
      return { bin: resolver.resolve(id), source: 'resolved' }
    } catch {
      // 继续尝试下一个入口；都没有则回退为不可运行。
    }
  }
  return { bin: '', source: 'missing' }
}

/** 对 seed / fixture 文件集合生成稳定的 16 位 SHA-256 指纹。 */
export function computeSeedHash(files = []) {
  const parts = []
  const seen = new Set()
  for (const candidate of files) {
    const raw = String(candidate ?? '').trim()
    if (!raw) continue
    const file = path.resolve(raw)
    if (seen.has(file) || !fs.existsSync(file)) continue
    seen.add(file)
    try {
      if (!fs.statSync(file).isFile()) continue
      parts.push(`${path.basename(file)}:${fs.readFileSync(file, 'utf8')}`)
    } catch {
      // 忽略不可读文件
    }
  }
  if (!parts.length) return ''
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16)
}

export function playwrightConfigOf(specDir, { maxDepth = 3 } = {}) {
  if (!specDir) return ''
  const tmpRoot = path.resolve(os.tmpdir())
  let current = path.resolve(specDir)
  for (let depth = 0; depth <= maxDepth; depth += 1) {
    for (const name of PLAYWRIGHT_CONFIGS) {
      const file = path.join(current, name)
      if (fs.existsSync(file)) return file
    }
    if (current === tmpRoot) break
    const parent = path.dirname(current)
    if (parent === current || parent === tmpRoot) break
    current = parent
  }
  return ''
}

/** `node <cli> test <specs> --config=<config> --reporter=json`。 */
export function buildCuratedCommand({ bin, specDir, specs = [], configPath = '' }) {
  const config = configPath || playwrightConfigOf(specDir)
  const args = ['test', ...specs]
  if (config) args.push(`--config=${config}`)
  args.push('--reporter=json')
  const runnable = /\.(?:c|m)?js$/i.test(bin) ? process.execPath : bin
  return {
    file: runnable,
    args: runnable === process.execPath ? [bin, ...args] : args,
    cwd: path.resolve(specDir || '.'),
  }
}

/** curated 初始化脚本：相对路径按 spec 目录解析，绝对路径原样使用。 */
export function resolveSeedScript(specDir, name) {
  const raw = String(name ?? '').trim()
  if (!raw) return ''
  return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(specDir || '.', raw)
}

/** 初始化脚本命令：Node 脚本用当前 node 启动，其余可执行文件直接 spawn。 */
export function buildSeedScriptCommand(scriptPath) {
  const resolved = path.resolve(scriptPath)
  const runnable = /\.(?:c|m)?js$/i.test(resolved) ? process.execPath : resolved
  return {
    file: runnable,
    args: runnable === process.execPath ? [resolved] : [],
    cwd: path.dirname(resolved),
  }
}

/** spec 内容里写死地址/凭据或依赖 fixture 环境时提示。 */
export function specEnvWarning(specDir, specs = []) {
  const contents = specs.map((name) => readText(path.join(specDir, name)))
  const hardcoded = contents.some((content) => HARDCODED_BASE.test(content) || HARDCODED_CREDENTIALS.test(content))
  // curated runner 不读取 fixtures.json、也不播种；fx() 依赖 MOM_FIXTURE_PREFIX。
  const fixtureDependent = contents.some((content) => /\bMOM_FIXTURE_PREFIX\b|\bfx\s*\(/.test(content))
  // Playwright 默认 actionTimeout=0，被弹窗遮罩拦住的点击会无限重试，
  // 把 playwright-test MCP 的 browser_click 调用卡到 Agent 会话超时才返回。
  const configPath = specDir ? playwrightConfigOf(specDir) : ''
  const config = configPath ? readText(configPath) : ''
  const noActionTimeout = Boolean(config) && !/actionTimeout\s*:/.test(config)
  return [
    hardcoded ? 'curated spec 未参数化：目标地址与登录凭据写死在 spec 内，插件传入的 targetUrl 与账号不生效' : '',
    fixtureDependent ? 'curated spec 依赖 fixture registry（fx()/MOM_FIXTURE_PREFIX），但 curated runner 不播种；请改用 pipeline run 或提供不依赖 fixture 的回归 spec' : '',
    noActionTimeout
      ? `playwright 配置缺少 actionTimeout（${path.basename(configPath)}）：弹窗遮罩拦截点击时会无限重试，Agent 会话会卡到超时`
      : '',
  ].filter(Boolean).join('；')
}

/**
 * 预检结果与 `regressions.preflight` 的 missing 风格一致：
 * `problems[]` 是 `{code, target, message}`，`ready` 为 false 时不得创建运行记录。
 */
export function curatedPreflight({
  outlineDir = '',
  specDir = '',
  outlines = [],
  specs = [],
  seedScripts = [],
  playwrightBin = '',
  requireOutlines = true,
} = {}) {
  const problems = []
  const outlineResults = outlines.map((name) => {
    const file = outlineDir ? path.join(outlineDir, name) : ''
    const present = Boolean(file) && fs.existsSync(file)
    const shape = present ? outlineShape(readText(file)) : { hasCoverageMap: false, caseCount: 0 }
    const reasons = []
    if (!present) {
      reasons.push('outline-missing')
      problems.push({ code: 'outline-missing', target: name, message: `大纲缺失: ${name}` })
    } else if (!shape.hasCoverageMap) {
      reasons.push('outline-invalid')
      problems.push({
        code: 'outline-invalid',
        target: name,
        message: `大纲缺少覆盖映射: ${name}`,
      })
    } else if (shape.caseCount === 0) {
      reasons.push('outline-invalid')
      problems.push({
        code: 'outline-invalid',
        target: name,
        message: `大纲没有 §CASE- 用例: ${name}`,
      })
    }
    return {
      name,
      present,
      hasCoverageMap: shape.hasCoverageMap,
      caseCount: shape.caseCount,
      problems: reasons,
    }
  })

  const specResults = specs.map((name) => {
    const file = specDir ? path.join(specDir, name) : ''
    const present = Boolean(file) && fs.existsSync(file)
    const size = present ? fs.statSync(file).size : 0
    const reasons = []
    if (!present || size === 0) {
      reasons.push('spec-missing')
      problems.push({
        code: 'spec-missing',
        target: name,
        message: present ? `spec 为空: ${name}` : `spec 缺失: ${name}`,
      })
    }
    return { name, present, size, problems: reasons }
  })

  const seedScriptResults = seedScripts.map((name) => {
    const file = resolveSeedScript(specDir, name)
    const present = Boolean(file) && fs.existsSync(file)
    const isFile = present ? fs.statSync(file).isFile() : false
    const size = present && isFile ? fs.statSync(file).size : 0
    const reasons = []
    if (!present || !isFile) {
      reasons.push('seed-script-missing')
      problems.push({
        code: 'seed-script-missing',
        target: name,
        message: `curated 初始化脚本缺失: ${name}`,
      })
    } else if (size === 0) {
      reasons.push('seed-script-empty')
      problems.push({
        code: 'seed-script-empty',
        target: name,
        message: `curated 初始化脚本为空: ${name}`,
      })
    }
    return { name, path: file, present: present && isFile, size, problems: reasons }
  })

  const fixtureDependent = specDir
    ? specs.some((name) => {
        const file = path.join(specDir, name)
        return fs.existsSync(file) && /\bMOM_FIXTURE_PREFIX\b|\bfx\s*\(/.test(readText(file))
      })
    : false
  if (fixtureDependent) {
    problems.push({
      code: 'fixture-dependent-spec',
      target: specDir,
      message: 'curated spec 依赖 fixture registry（fx()/MOM_FIXTURE_PREFIX），但 curated runner 不播种；请改用 pipeline run',
    })
  }

  const resolved = resolvePlaywrightBin({ configured: playwrightBin, specDir })
  const configPath = playwrightConfigOf(specDir)
  if (!resolved.bin) {
    problems.push({
      code: 'playwright-missing',
      target: specDir,
      message:
        resolved.source === 'missing-config'
          ? `playwrightBin 不存在: ${playwrightBin}`
          : '未找到 Playwright（spec 目录无法解析 @playwright/test/cli）',
    })
  }
  if (!configPath) {
    problems.push({
      code: 'config-missing',
      target: specDir,
      message: 'spec 目录及上级目录缺少 playwright.config.ts',
    })
  }

  return {
    ready: problems.length === 0 && (outlines.length > 0 || !requireOutlines) && specs.length > 0,
    outlineDir,
    specDir,
    outlines: outlineResults,
    specs: specResults,
    seedScripts: seedScriptResults,
    playwright: { bin: resolved.bin, source: resolved.source, configPath },
    specEnvWarning: specDir ? specEnvWarning(specDir, specs) : '',
    problems,
  }
}

// Playwright 报错带 ANSI 颜色码且很长：取第一条非空错误信息，压成单行并截断，供失败归因与重试使用。
const ANSI_PATTERN = /\u001b\[[0-9;]*m/g
function specErrorOf(spec) {
  const results = (spec?.tests || []).flatMap((test) => test?.results || [])
  for (const result of results) {
    const raw = result?.error?.message || result?.errors?.[0]?.message || ''
    const message = String(raw).replace(ANSI_PATTERN, '').replace(/\s+/g, ' ').trim()
    if (message) return message.slice(0, 300)
  }
  return ''
}

function specStatusOf(spec) {
  const results = (spec?.tests || []).flatMap((test) => test?.results || [])
  const statuses = results.map((result) => result?.status).filter(Boolean)
  // 必须先判 skipped：test.fixme / test.skip 的 spec 在 JSON reporter 里 `ok: true`
  // 且 results[].status='skipped'，若先走 `spec.ok === true` 分支会被误报成 passed，
  // 让 blocked/fixme 用例在 caseResults 里冒充通过（只剩 stats.skipped 能看出来）。
  if (statuses.length && statuses.every((status) => status === 'skipped')) {
    return 'skipped'
  }
  // 有 skipped 也有 passed（如 test.describe.skip 里部分跳过）按 skipped 记，不当作 passed。
  if (statuses.includes('skipped') && !statuses.some((status) => status === 'failed')) {
    return 'skipped'
  }
  if (spec?.ok === true || (statuses.length && statuses.every((status) => status === 'passed'))) {
    return 'passed'
  }
  if (statuses.length) return 'failed'
  return spec?.ok === false ? 'failed' : 'skipped'
}

/**
 * Playwright `--reporter=json` 输出：递归 `suites`，`specs[].tests[].results[]`。
 * 标题形如 `<spec>.spec.ts › 分组 › <用例>`，与现有用例重跑解析保持兼容。
 */
export function parsePlaywrightJson(output) {
  const value = String(output ?? '')
  const start = value.indexOf('{')
  if (start < 0) return null
  let parsed
  try {
    parsed = JSON.parse(value.slice(start))
  } catch {
    return null
  }
  if (!parsed || !Array.isArray(parsed.suites)) return null

  const caseResults = []
  const failedTests = []
  const walk = (suite, titles) => {
    const next = suite?.title ? [...titles, suite.title] : titles
    for (const spec of suite?.specs || []) {
      const status = specStatusOf(spec)
      const title = [...next, spec?.title].filter(Boolean).join(' › ') || '（未命名用例）'
      const durations = (spec?.tests || [])
        .flatMap((test) => test?.results || [])
        .map((result) => Number(result?.duration) || 0)
      const error = status === 'failed' ? specErrorOf(spec) : ''
      caseResults.push({
        title,
        status,
        file: suite?.file || '',
        durationMs: durations.length ? Math.max(...durations) : 0,
        ...(error ? { error } : {}),
      })
      if (status === 'failed') failedTests.push(title)
    }
    for (const child of suite?.suites || []) walk(child, next)
  }
  for (const suite of parsed.suites) walk(suite, [])

  const stats = parsed.stats || {}
  return {
    caseResults,
    failedTests,
    stats: {
      expected: Number(stats.expected) || 0,
      unexpected: Number(stats.unexpected) || 0,
      skipped: Number(stats.skipped) || 0,
      flaky: Number(stats.flaky) || 0,
    },
  }
}
