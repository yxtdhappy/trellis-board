/**
 * 运行质量派生：把 CLI 的三级证据（状态文件 > 日志 > 结果行布尔）统一成
 * `coverage` / `quality` / 运行状态，供运行记录与面板复用。
 *
 * 解析不到覆盖率时降级为 `coverage.available=false`，绝不默认为通过。
 */
import fs from 'node:fs'
import path from 'node:path'

const PERCENT = 100
const ANSI = /\u001b\[[0-9;]*m/g
// 失败原因只看日志尾部：硬失败发生在收尾阶段，整段 240k 日志里扫历史告警会取错。
const FAILURE_REASON_LINES = 200
const FAILURE_REASON_LIMIT = 300
// 硬失败关键字：CLI 只把它们打进日志，退出码不带信息。
const FAILURE_REASON = /SnapshotSparseError|Snapshot too sparse|Invalid fixture registry|fixture setup failed for|fixture seed mutated/
const QUALITY_BLOCK_MESSAGE_LIMIT = 300

export function emptyCoverage() {
  return {
    available: false,
    ratio: null,
    threshold: null,
    passed: null,
    matched: null,
    partial: null,
    missing: null,
    placeholder: null,
    assertions: null,
    source: 'none',
  }
}

function toInt(value) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? Math.round(number) : null
}

function stripAnsi(value) {
  return String(value ?? '').replace(ANSI, '')
}

function formatRatio(ratio) {
  return Number.isFinite(ratio) ? `${(ratio * PERCENT).toFixed(1)}%` : '（无覆盖率数值）'
}

export function normalizeCoverage(coverage) {
  if (!coverage || typeof coverage !== 'object') return emptyCoverage()
  const ratio = Number(coverage.ratio)
  const hasRatio = coverage.ratio !== null && coverage.ratio !== undefined && Number.isFinite(ratio)
  const rawThreshold = Number(coverage.threshold)
  const hasThreshold =
    coverage.threshold !== null &&
    coverage.threshold !== undefined &&
    Number.isFinite(rawThreshold)
  const passed = typeof coverage.passed === 'boolean' ? coverage.passed : null
  if (coverage.available === false || (!hasRatio && passed === null)) return emptyCoverage()
  return {
    available: true,
    ratio: hasRatio ? Math.max(0, Math.min(1, ratio)) : null,
    threshold: hasThreshold ? Math.max(0, Math.min(1, rawThreshold)) : null,
    passed,
    matched: toInt(coverage.matched),
    partial: toInt(coverage.partial),
    missing: toInt(coverage.missing),
    placeholder: toInt(coverage.placeholder),
    assertions: toInt(coverage.assertions),
    source: typeof coverage.source === 'string' && coverage.source ? coverage.source : 'none',
  }
}

/** `Alignment Coverage Ratio: 57.2% [FAILED]` / `Coverage Ratio: 57.2% | Matched: 44/97`。 */
export function parseCoverageLogs(logs) {
  const value = stripAnsi(logs)
  if (!value.trim()) return null
  let ratio = null
  let passed = null
  let matched = null

  const alignment = [
    ...value.matchAll(/Alignment Coverage Ratio:\s*([\d.]+)%\s*\[(PASSED|FAILED)\]/gi),
  ]
  if (alignment.length) {
    const latest = alignment[alignment.length - 1]
    ratio = Number(latest[1]) / PERCENT
    passed = latest[2].toUpperCase() === 'PASSED'
  }
  if (ratio === null) {
    const progress = [
      ...value.matchAll(
        /(?:^|\n)[^\S\n]*Coverage Ratio:\s*([\d.]+)%\s*\|\s*Matched:\s*(\d+)\/(\d+)/gi,
      ),
    ]
    if (progress.length) {
      const latest = progress[progress.length - 1]
      ratio = Number(latest[1]) / PERCENT
      matched = Number(latest[2])
    }
  }

  const steps = [
    ...value.matchAll(/Matched Steps:\s*(\d+)\s*\|\s*Partial:\s*(\d+)\s*\|\s*Missing:\s*(\d+)/gi),
  ]
  const latestSteps = steps.length ? steps[steps.length - 1] : null
  if (matched === null && latestSteps) matched = Number(latestSteps[1])

  const quality =
    /Script quality:\s*(\d+) step\(s\) left as NEED_SNAPSHOT placeholders,\s*(\d+) assertion\(s\) in total/i.exec(
      value,
    )

  if (ratio === null && !latestSteps && !quality) return null
  return {
    available: ratio !== null || passed !== null,
    ratio: ratio !== null ? Math.max(0, Math.min(1, ratio)) : null,
    passed,
    matched,
    partial: latestSteps ? Number(latestSteps[2]) : null,
    missing: latestSteps ? Number(latestSteps[3]) : null,
    placeholder: quality ? Number(quality[1]) : null,
    assertions: quality ? Number(quality[2]) : null,
    source: 'log',
  }
}

/**
 * `[ScenarioGenerator] Selector contract warnings:` 之后逐行
 * `line 968 [exact-name-on-weint-operation] message`；遇到不匹配的行结束本次收集。
 */
export function parseSelectorWarnings(logs) {
  const lines = stripAnsi(logs).split('\n')
  const warnings = []
  const seen = new Set()
  let collecting = false
  for (const line of lines) {
    if (/\[ScenarioGenerator\]\s*Selector contract warnings:/i.test(line)) {
      collecting = true
      continue
    }
    if (!collecting) continue
    const match = /^\s*line\s+(\d+)\s*\[([^\]]+)\]\s*(.+)$/.exec(line)
    if (!match) {
      collecting = false
      continue
    }
    const warning = {
      line: Number(match[1]),
      rule: match[2].trim(),
      message: match[3].trim(),
    }
    const key = `${warning.line}::${warning.rule}::${warning.message}`
    if (seen.has(key)) continue
    seen.add(key)
    warnings.push(warning)
  }
  return warnings
}

/**
 * CLI 的硬失败原因只打在 stderr 里、退出码恒为 1（例如页面快照过稀疏抛出的
 * `SnapshotSparseError: Snapshot too sparse (12 < 20); ...`）。从日志尾部取最近一条
 * 命中行，去掉类名前缀，交给 run.error，否则面板只剩「scenario-copilot 退出码 1」。
 */
export function parseFailureReason(logs) {
  const lines = stripAnsi(logs).split('\n')
  const from = Math.max(0, lines.length - FAILURE_REASON_LINES)
  for (let index = lines.length - 1; index >= from; index -= 1) {
    const line = lines[index].trim()
    if (!FAILURE_REASON.test(line)) continue
    return line.replace(/^\w*Error:\s*/, '').slice(0, FAILURE_REASON_LIMIT)
  }
  return ''
}

/** 只允许读 allowRoots 下的状态文件，避免按日志给的任意路径读盘。 */
export function readCoverageState(statePath, { allowRoots = [] } = {}) {
  const target = String(statePath ?? '').trim()
  if (!target) return null
  const resolved = path.resolve(target)
  const allowed = allowRoots
    .map((root) => path.resolve(String(root ?? '')))
    .filter(Boolean)
    .some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`))
  if (!allowed) return null
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'))
  } catch {
    return null
  }
  const coverage = parsed?.coverage
  if (!coverage || typeof coverage !== 'object') return null
  const normalized = normalizeCoverage({ ...coverage, available: true, source: 'state' })
  return normalized.available ? normalized : null
}

/**
 * 结构化质量阻断（坏脚本语法门等）：core 在结果行与 run report 里写
 * `{ code, message, reasons }`，无阻断时为 null。插件不解释 code 语义，只把它抬成
 * block 级原因并据判定运行失败；形状不认识就当没有（不猜）。
 */
export function normalizeQualityBlock(raw) {
  if (!raw || typeof raw !== 'object') return null
  const code = typeof raw.code === 'string' ? raw.code.trim() : ''
  const message = typeof raw.message === 'string' ? raw.message.trim() : ''
  const reasons = (Array.isArray(raw.reasons) ? raw.reasons : [])
    .map((item) => {
      if (typeof item === 'string') return item.trim()
      if (item && typeof item === 'object') {
        return String(item.message ?? item.code ?? '').trim()
      }
      return ''
    })
    .filter(Boolean)
  if (!code && !message && reasons.length === 0) return null
  return { code, message, reasons }
}

// `SYNTAX_ERROR` → `syntax-error`，与既有原因码（`coverage-below-threshold`）同一风格。
function blockReasonCode(code) {
  const kebab = String(code ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return kebab || 'quality-block'
}

function qualityBlockReason(block) {
  const message = [block.message, block.reasons.join('；')]
    .filter(Boolean)
    .join('：')
    .slice(0, QUALITY_BLOCK_MESSAGE_LIMIT)
  return {
    code: blockReasonCode(block.code),
    severity: 'block',
    message: message || '质量门阻断',
  }
}

/** 结果行只有 `coveragePassed` 布尔值，没有数值；仍比"默认为通过"可靠。 */
export function coverageFromResult(result) {
  if (!result || typeof result !== 'object') return null
  if (typeof result.coveragePassed !== 'boolean') return null
  return { ...emptyCoverage(), available: true, passed: result.coveragePassed, source: 'result' }
}

export function resolveCoverage({
  statePath = '',
  logs = '',
  result = null,
  allowRoots = [],
} = {}) {
  return (
    readCoverageState(statePath, { allowRoots }) ||
    parseCoverageLogs(logs) ||
    coverageFromResult(result) ||
    emptyCoverage()
  )
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeHollowCases(hollowCases) {
  return (Array.isArray(hollowCases) ? hollowCases : [])
    .map((item) => {
      if (typeof item === 'string') return { caseId: item.trim(), title: '' }
      if (!item || typeof item !== 'object') return null
      return {
        caseId: String(item.caseId ?? item.id ?? '').trim(),
        title: String(item.title ?? '').trim(),
      }
    })
    .filter((item) => item && (item.caseId || item.title))
}

function isHollowCaseResult(title, hollow) {
  const target = String(title ?? '')
  if (!target) return false
  if (hollow.caseId) {
    const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(hollow.caseId)}(?![0-9])`, 'i')
    if (pattern.test(target)) return true
  }
  return Boolean(hollow.title && (target === hollow.title || target.includes(hollow.title)))
}

/**
 * 空壳用例（生成失败、没有可执行代码）不能被计入 passed：把对应 caseResults 标为
 * failed 并留下 `hollow: true` / `statusReason: 'hollow-case'`，供面板与门禁识别。
 */
export function reconcileHollowCaseResults(caseResults, hollowCases) {
  const hollow = normalizeHollowCases(hollowCases)
  const cases = Array.isArray(caseResults) ? caseResults : []
  if (hollow.length === 0) return cases
  return cases.map((item) => {
    if (!item || typeof item !== 'object') return item
    if (String(item.status ?? '') !== 'passed') return { ...item }
    if (!hollow.some((entry) => isHollowCaseResult(item.title, entry))) return { ...item }
    return { ...item, status: 'failed', hollow: true, statusReason: 'hollow-case' }
  })
}

export function buildQuality({
  kind = 'generated',
  coverage = null,
  placeholderSteps = 0,
  assertionCount = 0,
  hollowCases = [],
  selectorWarnings = [],
  specAudit = [],
  failedTests = [],
  caseResults = [],
  paused = false,
  qualityBlock = null,
} = {}) {
  const runKind = kind === 'curated' ? 'curated' : 'generated'
  const block = normalizeQualityBlock(qualityBlock)
  const normalized = normalizeCoverage(coverage)
  const hollow = Array.isArray(hollowCases) ? hollowCases : []
  const warnings = Array.isArray(selectorWarnings) ? selectorWarnings : []
  const audit = Array.isArray(specAudit) ? specAudit : []
  const failed = Array.isArray(failedTests) ? failedTests : []
  const cases = reconcileHollowCaseResults(caseResults, hollow)
  const placeholders = toInt(placeholderSteps) ?? 0
  const assertions = toInt(assertionCount) ?? 0
  const hollowBlocked = hollow.length > 0
  // 空壳用例不是普通的占位步骤：它没有可执行代码，必须按失败计，不能静默通过。
  const executionFailed =
    failed.length > 0 || cases.some((item) => item?.status === 'failed') || hollowBlocked

  const reasons = []
  // 语法门等结构化阻断先于覆盖率：脚本没生成出来，谈覆盖率没有意义。
  if (block) reasons.push(qualityBlockReason(block))
  const coverageKnown =
    runKind === 'curated' || (normalized.available && normalized.passed !== null)
  if (runKind === 'generated') {
    if (!coverageKnown) {
      reasons.push({
        code: 'coverage-unknown',
        severity: 'block',
        message: '未检测到覆盖率结论（状态文件/日志/结果行均不可用）',
      })
    } else if (normalized.passed === false) {
      const thresholdText =
        normalized.threshold !== null ? `（${formatRatio(normalized.threshold)}）` : ''
      reasons.push({
        code: 'coverage-below-threshold',
        severity: 'block',
        message:
          normalized.ratio === null
            ? `覆盖率未达阈值${thresholdText}（未检测到数值）`
            : `覆盖率 ${formatRatio(normalized.ratio)}，未达阈值${thresholdText}`,
      })
    }
  }
  if (hollow.length > 0) {
    const ids = normalizeHollowCases(hollow)
      .map((item) => item.caseId || item.title)
      .filter(Boolean)
      .slice(0, 3)
      .join('、')
    reasons.push({
      code: 'hollow-cases',
      severity: 'block',
      message: `空壳用例 ${hollow.length} 个（无可执行代码，已按失败处理${ids ? `：${ids}` : ''}）`,
    })
  }
  // 占位步骤与选择器告警只作为原因展示，不单独拦截（Q3）。
  if (placeholders > 0) {
    reasons.push({
      code: 'placeholder-steps',
      severity: 'warn',
      message: `占位步骤 ${placeholders} 个（NEED_SNAPSHOT 未补齐）`,
    })
  }
  if (warnings.length > 0) {
    reasons.push({
      code: 'selector-warnings',
      severity: 'warn',
      message: `选择器契约告警 ${warnings.length} 条`,
    })
  }
  // 生成 spec 的静态校验（filter 作用域 / 固定唯一字面量 / 缺清理钩子 / 整行快照）：
  // 只作为可读告警展示，不默认阻断；需要硬拦时由 qualityBlock 或配置开关决定。
  if (audit.length > 0) {
    reasons.push({
      code: 'spec-audit',
      severity: 'warn',
      message: `${audit.length} 条静态校验命中：${audit
        .slice(0, 3)
        .map((item) => `${item.rule}@${item.file || '?'}${item.line ? `:${item.line}` : ''}`)
        .join('；')}${audit.length > 3 ? ' …' : ''}`,
    })
  }

  const blocked = reasons.some((reason) => reason.severity === 'block')
  // 结构化阻断 / 空壳用例是确定性失败（gate=failed），不再是"实验态"。
  const gate =
    block || hollowBlocked ? 'failed' : !coverageKnown ? 'unknown' : blocked ? 'experimental' : 'passed'
  // Generate 恒为实验态（Q1）；paused 保留状态但带实验徽标（Q4）。
  const experimental =
    block || hollowBlocked
      ? false
      : runKind === 'generated' || Boolean(paused) || gate !== 'passed'

  return {
    gate,
    experimental,
    reasons,
    qualityBlock: block,
    placeholderSteps: placeholders,
    assertionCount: assertions,
    hollowCases: hollow,
    selectorWarnings: warnings,
    executionFailed,
  }
}

/**
 * Generate 恒为实验态（Q1）：覆盖率达标也不显示"成功"，验收看 curated 回归。
 * `exitCode === null` 表示进程没正常退出（被信号终止 / 启动失败），仍按失败处理。
 */
export function deriveRunStatus({
  kind = 'generated',
  exitCode = null,
  paused = false,
  cancelled = false,
  quality = null,
} = {}) {
  if (cancelled) return 'cancelled'
  if (paused) return 'paused'
  if (quality?.executionFailed === true) return 'failed'
  // 结构化阻断（如坏脚本语法门）即便没有失败用例、退出码非空也必须是 failed。
  if (quality?.qualityBlock) return 'failed'
  if (exitCode === null || exitCode === undefined) return 'failed'
  if (kind === 'curated') return exitCode === 0 ? 'succeeded' : 'failed'
  return 'experimental'
}

/** 组终态：paused / 实验态子运行不再被算作成功（G5）。 */
export function groupStatus(children = []) {
  const statuses = (Array.isArray(children) ? children : [])
    .map((child) => child?.status)
    .filter(Boolean)
  if (statuses.length === 0) return 'failed'
  if (statuses.some((status) => ['running', 'queued', 'retrying'].includes(status))) {
    return 'running'
  }
  if (statuses.every((status) => status === 'cancelled')) return 'cancelled'
  const failed = statuses.filter((status) => status === 'failed').length
  const passed = statuses.filter((status) => status === 'succeeded').length
  if (failed > 0) return passed > 0 ? 'partial' : 'failed'
  if (passed === statuses.length) return 'succeeded'
  return 'experimental'
}
