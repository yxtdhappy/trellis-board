/**
 * 质量门禁：draft → reviewed → stable 的三态生命周期与判定策略。
 *
 * 职责边界（Phase 5 契约）：
 * - core CLI 只产证据：覆盖率（含 `basis`）、失败分类、`scriptHash`、`seedHash`、run report。
 * - 插件持有生命周期、策略与持久化，**不**从日志关键字反推失败分类。
 *
 * 证据是快照而不是引用：运行日志只在内存里（`runs[].logs` 重载后清空），
 * 所以记录里只留稳定标量 + `runReportPath` 供深读。
 *
 * `ctx.store` 没有 CAS（整数组覆盖写），因此所有写操作走同一条 promise 链串行化；
 * idempotency 由 `requestId` + 载荷哈希保证。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

/** core 写出的 `ScenarioRunReport.version`：新版固定写 2，v1 是旧运行留下的兼容形态。 */
export const RUN_REPORT_VERSION = 2
export const RUN_REPORT_VERSIONS = [1, 2]
export const GATE_STATES = ['draft', 'reviewed', 'stable']

/**
 * 默认策略：`curatedGateMinCases` 默认 10（如当前实际 curated 用例数更少，会显式报
 * `curated-below-min-cases`，而不是悄悄放宽门槛）。
 */
export const DEFAULT_GATE_POLICY = {
  generatedRatio: 0.7,
  generatedDelta: 0.3,
  curatedGateMinCases: 10,
  evidenceTtlHours: 72,
  requireSeedHash: true,
  quarantineGreenRuns: 2,
}

// 0.45 + 0.30 这类浮点差值会落在 0.7500000000000001 / 0.29999999999999993 上。
const EPSILON = 1e-9
const HOUR_MS = 3_600_000
const SEVERITY_ORDER = { block: 0, warn: 1 }

function str(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

function num(value) {
  const parsed = Number(value)
  return value === null || value === undefined || value === '' || !Number.isFinite(parsed)
    ? null
    : parsed
}

function clampRatio(value, fallback) {
  const parsed = num(value)
  if (parsed === null) return fallback
  return Math.max(0, Math.min(1, parsed))
}

export function normalizeGatePolicy(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const configuredMin = num(source.curatedGateMinCases)
  const ttl = num(source.evidenceTtlHours)
  const greenRuns = num(source.quarantineGreenRuns)
  return {
    generatedRatio: clampRatio(source.generatedRatio, DEFAULT_GATE_POLICY.generatedRatio),
    generatedDelta: clampRatio(source.generatedDelta, DEFAULT_GATE_POLICY.generatedDelta),
    curatedGateMinCases:
      configuredMin !== null && configuredMin >= 0
        ? Math.min(200, Math.round(configuredMin))
        : DEFAULT_GATE_POLICY.curatedGateMinCases,
    evidenceTtlHours:
      ttl !== null && ttl > 0
        ? Math.min(24 * 30, Math.max(1, Math.round(ttl)))
        : DEFAULT_GATE_POLICY.evidenceTtlHours,
    requireSeedHash: source.requireSeedHash !== false,
    quarantineGreenRuns:
      greenRuns !== null && greenRuns >= 0
        ? Math.min(10, Math.round(greenRuns))
        : DEFAULT_GATE_POLICY.quarantineGreenRuns,
  }
}

/** 门禁记录的主键：curated 用 subjectKey（`curated:<project>`），生成运行用 stateKey。 */
export function gateKeyOf(run = {}) {
  if (str(run.kind) === 'curated') return str(run.subjectKey) || 'curated:default'
  return str(run.stateKey) || str(run.subjectKey)
}

function withinRoots(resolved, allowRoots) {
  return (Array.isArray(allowRoots) ? allowRoots : [])
    .map((root) => str(root))
    .filter(Boolean)
    .map((root) => path.resolve(root))
    .some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`))
}

/**
 * 读 core 写的 `<slug>.run-report.json`。插件不 import core，复制这十几行读取逻辑，
 * 不在支持列表的版本就当不存在（宁缺证据，不猜）。
 */
export function readRunReport(reportPath, { allowRoots = [] } = {}) {
  const target = str(reportPath)
  if (!target) return null
  const resolved = path.resolve(target)
  if (!withinRoots(resolved, allowRoots)) return null
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'))
  } catch {
    return null
  }
  if (!parsed || !RUN_REPORT_VERSIONS.includes(parsed.version)) return null
  return parsed
}

function hashOf(value) {
  return createHash('sha256').update(String(value)).digest('hex')
}

function failuresHash(failures) {
  const lines = (Array.isArray(failures) ? failures : [])
    .map((item) => `${str(item?.testTitle)}::${str(item?.category).toUpperCase()}`)
    .sort()
  return lines.length ? hashOf(lines.join('\n')).slice(0, 16) : ''
}

function payloadHash(value) {
  return hashOf(JSON.stringify(value)).slice(0, 16)
}

function specListKey(list) {
  return (Array.isArray(list) ? list : [])
    .map((item) => `${str(item?.name)}:${str(item?.hash)}`)
    .filter(Boolean)
    .sort()
    .join(',')
}

/**
 * 把一次运行压成门禁证据快照。优先级：run report > 结果行字段 > 状态文件派生值。
 * 覆盖率数值与 `basis` 都以 report 为准（`ScenarioRunState.coverage` 没有 basis）。
 */
export function evidenceFromRun(run, { report = null } = {}) {
  if (!run || typeof run !== 'object') return null
  const engine = str(run.engine) || 'legacy-cli'
  const kind = str(run.kind) === 'curated' ? 'curated' : 'generated'
  const reportCoverage =
    report && report.coverage && typeof report.coverage === 'object' ? report.coverage : null
  const runCoverage = run.coverage && typeof run.coverage === 'object' ? run.coverage : null
  const ratio = num(reportCoverage?.ratio) ?? num(runCoverage?.ratio)
  const basis =
    str(reportCoverage?.basis) || str(run.coverageBasis) || (kind === 'curated' ? '' : 'static')
  const failureSource =
    Array.isArray(report?.failures) && report.failures.length
      ? report.failures
      : Array.isArray(run.failures)
        ? run.failures
        : []
  const failures = failureSource
    .map((item) => ({
      testTitle: str(item?.testTitle),
      category: str(item?.category).toUpperCase(),
      owner: str(item?.owner),
      reason: str(item?.reason),
      stepId: str(item?.stepId),
      errorMessage: str(item?.errorMessage),
      tracePath: str(item?.tracePath),
      errorContextPath: str(item?.errorContextPath),
      hasTrace: Boolean(str(item?.tracePath)),
      hasErrorContext: Boolean(str(item?.errorContextPath)),
      lastPass: str(item?.lastPass),
    }))
    .filter((item) => item.category)
  const fixtures =
    report?.fixtures && typeof report.fixtures === 'object'
      ? report.fixtures
      : run.fixtures && typeof run.fixtures === 'object'
        ? run.fixtures
        : null
  const stats = run.stats && typeof run.stats === 'object' ? run.stats : null
  const caseResults = (Array.isArray(run.caseResults) ? run.caseResults : []).map((item) => ({
    title: str(item?.title),
    status: str(item?.status),
  }))
  const quality =
    run.quality && typeof run.quality === 'object'
      ? {
          gate: str(run.quality.gate),
          experimental: run.quality.experimental === true,
          reasons: (Array.isArray(run.quality.reasons) ? run.quality.reasons : []).map((item) => ({
            code: str(item?.code),
            severity: str(item?.severity),
            message: str(item?.message),
          })),
          hollowCases: (Array.isArray(run.quality.hollowCases)
            ? run.quality.hollowCases
            : Array.isArray(run.hollowCases)
              ? run.hollowCases
              : []
          ).map((item) => ({
            caseId: str(item?.caseId ?? item?.id ?? (typeof item === 'string' ? item : '')),
            title: str(item?.title),
          })),
        }
      : null
  const outlineIssues = (Array.isArray(run.outlineIssues) && run.outlineIssues.length
    ? run.outlineIssues
    : Array.isArray(run.outlineWarnings)
      ? [...run.outlineWarnings]
      : [])
    .map((item) => {
      if (typeof item === 'string') {
        return { code: 'outline-warning', severity: 'warn', message: str(item) }
      }
      return {
        code: str(item?.code) || 'outline-issue',
        severity: str(item?.severity) === 'block' ? 'block' : 'warn',
        message: str(item?.message),
        line: num(item?.line) ?? null,
      }
    })
    .filter((item) => item.message || item.code)
  const failedCases = caseResults.filter((item) => item.status === 'failed')
  return {
    runId: str(run.id),
    kind,
    status: str(run.status),
    finishedAt: str(run.finishedAt) || str(run.startedAt),
    startedAt: str(run.startedAt),
    testVersion: str(run.testVersion),
    outline: str(run.outline),
    runReportPath: str(run.runReportPath) || str(report?.runReportPath),
    scriptHash: str(report?.scriptHash) || str(run.scriptHash),
    snapshotHash: str(report?.snapshotHash),
    coverage:
      kind === 'curated'
        ? null
        : {
            ratio,
            basis,
            source: str(reportCoverage ? 'report' : runCoverage?.source) || 'none',
          },
    coverageBasis: basis,
    failures,
    failuresHash: failuresHash(failures),
    seedHash: str(fixtures?.seedHash),
    registryHash: str(fixtures?.registryHash),
    mutatedReadOnly: Array.isArray(fixtures?.mutatedReadOnly)
      ? fixtures.mutatedReadOnly.map(String)
      : [],
    quality,
    outlineIssues,
    stats: stats
      ? {
          expected: num(stats.expected) ?? 0,
          unexpected: num(stats.unexpected) ?? 0,
          skipped: num(stats.skipped) ?? 0,
          flaky: num(stats.flaky) ?? 0,
        }
      : null,
    caseResults,
    expected: num(stats?.expected) ?? caseResults.length,
    unexpected: num(stats?.unexpected) ?? failedCases.length,
    flaky: num(stats?.flaky) ?? 0,
    // 引擎来源与固化证据：agent-mcp 运行必须带 CASE 固化结论（跑绿落盘 + curated 验收）。
    engine,
    solidification:
      run.solidify && typeof run.solidify === 'object'
        ? {
            state: str(run.solidify.state),
            cases: Array.isArray(run.solidify.cases)
              ? run.solidify.cases.map((item) => ({
                  id: str(item?.id),
                  state: str(item?.state),
                  specPath: str(item?.specPath),
                }))
              : [],
            curatedRunId: str(run.solidify.curatedRunId || run.curatedRunId),
          }
        : null,
  }
}

/** 本次证据对应的产物指纹；与记录里的 `artifact` 比对即可判定产物是否已变。 */
export function observedArtifact({ generated = null, curated = null, curatedSpecs = [] } = {}) {
  return {
    testVersion: str(generated?.testVersion),
    scriptHash: str(generated?.scriptHash),
    curatedSpecs: (Array.isArray(curatedSpecs) ? curatedSpecs : [])
      .map((item) => ({ name: str(item?.name), hash: str(item?.hash) }))
      .filter((item) => item.name),
    seedHash: str(generated?.seedHash),
    registryHash: str(generated?.registryHash),
    curatedRunId: str(curated?.runId),
  }
}

/** 产物指纹变化：返回变化维度（`script` / `seed` / `curated-specs`），无变化返回 ''。 */
export function artifactChange(artifact, observed) {
  if (!artifact || !observed) return ''
  if (artifact.scriptHash && observed.scriptHash && artifact.scriptHash !== observed.scriptHash) {
    return 'script'
  }
  if (artifact.seedHash && observed.seedHash && artifact.seedHash !== observed.seedHash) {
    return 'seed'
  }
  const before = specListKey(artifact.curatedSpecs)
  const after = specListKey(observed.curatedSpecs)
  if (before && after && before !== after) return 'curated-specs'
  return ''
}

function ratioText(ratio) {
  return Number.isFinite(ratio) ? `${(ratio * 100).toFixed(1)}%` : '（无覆盖率数值）'
}

function ppText(delta) {
  const sign = delta >= 0 ? '+' : '-'
  return `${sign}${(Math.abs(delta) * 100).toFixed(1)}pp`
}

function titlesOf(failures, limit = 3) {
  return failures
    .map((item) => str(item?.testTitle))
    .filter(Boolean)
    .slice(0, limit)
    .join('、')
}

function countCategory(failures, category) {
  return failures.filter((item) => str(item?.category).toUpperCase() === category).length
}

/**
 * 失败归因摘要：把确认产品 bug、疑似产品 bug 与其它分类压成同表行，
 * 供面板/报告展示归因理由与证据指针（trace / errorContext 只报有无，不暴露路径本体之外的推断）。
 */
export function failureAttribution(failures) {
  return (Array.isArray(failures) ? failures : [])
    .map((item) => ({
      testTitle: str(item?.testTitle),
      category: str(item?.category).toUpperCase(),
      owner: str(item?.owner),
      reason: str(item?.reason),
      stepId: str(item?.stepId),
      hasTrace: Boolean(str(item?.tracePath)) || item?.hasTrace === true,
      hasErrorContext: Boolean(str(item?.errorContextPath)) || item?.hasErrorContext === true,
    }))
    .filter((item) => item.category)
}

/**
 * 门禁判定（纯函数，只读证据）。
 *
 * `target: 'reviewed'` 只看「这次运行自身够不够格进入评审」（运行门槛通过 + 硬失败分类）。
 * `target: 'stable'` 叠加：覆盖率口径与阈值（含 +30pp 增量）、seed 未变、curated N/N、
 * 证据新鲜度、产物指纹未变、零隔离。
 */
export function evaluateGate({
  target = 'stable',
  kind = 'generated',
  evidence = null,
  curated = null,
  artifact = null,
  observed = null,
  baseline = null,
  quarantine = [],
  policy = DEFAULT_GATE_POLICY,
  now = Date.now(),
} = {}) {
  const rules = normalizeGatePolicy(policy)
  const stableOnly = target === 'stable'
  const reasons = []
  const push = (code, message, severity = 'block') => reasons.push({ code, message, severity })

  const runKind = kind === 'curated' ? 'curated' : 'generated'
  const quality = evidence?.quality || null
  if (!quality) {
    push('run-quality-missing', '缺少运行质量结论（无结果行或运行未收尾）')
  } else {
    const blockReasons = (quality.reasons || []).filter((item) => item.severity === 'block')
    const hollowReasons = blockReasons.filter((item) => item.code === 'hollow-cases')
    const hollowCases = Array.isArray(quality.hollowCases) ? quality.hollowCases : []
    if (hollowReasons.length || hollowCases.length) {
      const ids = hollowCases
        .map((item) => str(item?.caseId) || str(item?.title))
        .filter(Boolean)
        .slice(0, 3)
      push(
        'hollow-cases',
        `空壳用例不可放行${ids.length ? `：${ids.join('、')}` : ''}（无可执行代码，不能计为通过）`,
      )
    }
    const otherBlocks = blockReasons.filter((item) => item.code !== 'hollow-cases')
    if (quality.gate !== 'passed' && (!hollowReasons.length || otherBlocks.length)) {
      const detail = otherBlocks.map((item) => item.message).join('；') ||
        (hollowReasons.length ? '' : blockReasons.map((item) => item.message).join('；'))
      push('run-gate-not-passed', detail ? `运行门槛未通过：${detail}` : '运行门槛未通过')
    }
  }

  // 大纲一致性硬矛盾（startRun 已阻断，这里兜住旧运行/强制下发的证据）。
  const outlineBlocks = (Array.isArray(evidence?.outlineIssues) ? evidence.outlineIssues : []).filter(
    (item) => str(item.severity) === 'block',
  )
  if (outlineBlocks.length) {
    push(
      'outline-evidence-mismatch',
      `大纲与页面证据不一致 ${outlineBlocks.length} 处：${outlineBlocks
        .slice(0, 3)
        .map((item) => str(item.message))
        .filter(Boolean)
        .join('；')}`,
    )
  }

  // 失败分类：PRODUCT_BUG（确认产品 bug）/ ENV_BLOCKED / seed 被改写一律拦截；
  // PRODUCT_BUG_SUSPECTED（疑似产品 bug，待人工复核）只提示，不阻断 reviewed/stable；
  // UNKNOWN 对 stable 拦截、对 reviewed 只提示；FLOW_DRIFT / FIXTURE_MISSING / FLAKE 只提示。
  const failures = Array.isArray(evidence?.failures) ? evidence.failures : []
  const productBug = failures.filter((item) => str(item.category).toUpperCase() === 'PRODUCT_BUG')
  if (productBug.length) {
    push('open-product-bug', `${productBug.length} 个 PRODUCT_BUG：${titlesOf(productBug)}`)
  }
  const suspectedBug = failures.filter(
    (item) => str(item.category).toUpperCase() === 'PRODUCT_BUG_SUSPECTED',
  )
  if (suspectedBug.length) {
    push(
      'suspected-product-bug',
      `${suspectedBug.length} 个疑似产品 bug（PRODUCT_BUG_SUSPECTED，待人工复核）：${titlesOf(
        suspectedBug,
      )}`,
      'warn',
    )
  }
  const envBlocked = failures.filter((item) => str(item.category).toUpperCase() === 'ENV_BLOCKED')
  if (envBlocked.length) {
    push('env-blocked', `${envBlocked.length} 个 ENV_BLOCKED：${titlesOf(envBlocked)}`)
  }
  const unknown = failures.filter((item) => str(item.category).toUpperCase() === 'UNKNOWN')
  if (unknown.length) {
    push(
      'unknown-failure',
      `${unknown.length} 个未归因失败（UNKNOWN）：${titlesOf(unknown)}`,
      stableOnly ? 'block' : 'warn',
    )
  }
  const drift = countCategory(failures, 'FLOW_DRIFT')
  if (drift)
    push('flow-drift', `${drift} 个 FLOW_DRIFT（脚本与页面对不上，测试资产侧处理）`, 'warn')
  const fixtureMissing = countCategory(failures, 'FIXTURE_MISSING')
  if (fixtureMissing) {
    push('fixture-missing', `${fixtureMissing} 个 FIXTURE_MISSING（环境缺少测试数据）`, 'warn')
  }
  const flake = countCategory(failures, 'FLAKE')
  if (flake) push('flake-observed', `${flake} 个 FLAKE（与上次绿色运行同脚本，需复核）`, 'warn')
  if ((evidence?.mutatedReadOnly || []).length) {
    push(
      'seed-mutated',
      `seed 只读行被改写：${evidence.mutatedReadOnly.slice(0, 3).join('、')}；种子必须保持不变`,
    )
  }

  if (stableOnly) {
    if (runKind === 'generated') applyGeneratedCoverage({ evidence, baseline, rules, push })
    applySeed({ evidence, artifact, rules, push })
    applyCurated({ curated, rules, push })
    applyFreshness({ evidence, curated, rules, now, push })
    applyArtifactChange({ artifact, observed, push })
    const quarantined = Array.isArray(quarantine) ? quarantine : []
    if (quarantined.length) {
      push(
        'quarantined-cases',
        `Quarantine 中仍有 ${quarantined.length} 个用例（${quarantined
          .map((item) => str(item?.case))
          .filter(Boolean)
          .slice(0, 3)
          .join('、')}），stable 要求零隔离`,
      )
    }
  }

  reasons.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9))
  const blocked = reasons.some((item) => item.severity === 'block')
  return {
    target,
    kind: runKind,
    blocked,
    ok: !blocked,
    reasons,
    failureAttribution: failureAttribution(failures),
  }
}

function applyGeneratedCoverage({ evidence, baseline, rules, push }) {
  if (!evidence) {
    push('generated-evidence-missing', '未找到可用于门禁的生成运行证据')
    return
  }
  const ratio = num(evidence.coverage?.ratio)
  const basis = str(evidence.coverage?.basis) || 'static'
  if (basis !== 'executed') {
    push(
      'coverage-not-executed',
      `覆盖率口径是 ${basis}，静态口径不能作为门禁证据（需要 executed）`,
    )
  }
  if (ratio === null) {
    push('coverage-unknown', '未检测到覆盖率结论（状态文件/日志/结果行均不可用）')
    return
  }
  const scriptHash = str(evidence.scriptHash)
  const baselineRatio = num(baseline?.ratio)
  // 增量只在脚本未变时可比（scriptHash 缺失时按不可比处理，避免误放行）。
  const comparable = Boolean(
    baseline &&
    baselineRatio !== null &&
    (str(baseline.scriptHash) || '') === scriptHash &&
    scriptHash !== '',
  )
  const delta = comparable ? ratio - baselineRatio : null
  const absolute = ratio >= rules.generatedRatio - EPSILON
  const relative = comparable && delta >= rules.generatedDelta - EPSILON
  if (absolute || relative) return
  const baselineText = comparable
    ? `，较基线 ${ratioText(baselineRatio)} 仅 ${ppText(delta)}`
    : baseline
      ? '，基线脚本已变更（scriptHash 不同），增量口径不适用'
      : '，且无可用基线（只能按绝对阈值判定）'
  push(
    'coverage-below-threshold',
    `覆盖率 ${ratioText(ratio)}，未达 ${ratioText(rules.generatedRatio)} 且较基线不足 ${ppText(
      rules.generatedDelta,
    )}${baselineText}`,
  )
}

function applySeed({ evidence, artifact, rules, push }) {
  const observed = str(evidence?.seedHash)
  const declared = str(artifact?.seedHash)
  if (!observed) {
    push(
      'seed-not-declared',
      '证据未声明 seedHash（无 fixtures 注册表），无法证明种子未变',
      rules.requireSeedHash ? 'block' : 'warn',
    )
    return
  }
  if (declared && declared !== observed) {
    push('seed-changed', `seedHash 由 ${declared} 变为 ${observed}，证据不可比`)
  }
}

function applyCurated({ curated, rules, push }) {
  if (!curated) {
    push('curated-missing', '缺少 curated 回归证据：stable 必须由 curated N/N 支撑')
    return
  }
  const expected = num(curated.expected) ?? 0
  const unexpected = num(curated.unexpected) ?? 0
  const flaky = num(curated.flaky) ?? 0
  const cases = Array.isArray(curated.caseResults) ? curated.caseResults : []
  const passed = cases.filter((item) => str(item.status) === 'passed').length
  // skipped（test.fixme / test.skip）不是通过也不是失败：单独计数并告警，
  // 不能混进 failing 里让门禁报「用例失败」，也不能算进 passed 冒充 N/N。
  const skipped = cases.filter((item) => str(item.status) === 'skipped')
  const failing = cases.filter((item) => {
    const status = str(item.status)
    return status !== 'passed' && status !== 'skipped'
  })
  if (skipped.length) {
    const titles = skipped
      .slice(0, 3)
      .map((item) => str(item.title))
      .join('、')
    push(
      'curated-cases-skipped',
      `curated 有 ${skipped.length} 个用例被跳过（test.fixme/skip，未真正执行）：${titles}`,
      'warn',
    )
  }
  if (str(curated.status) !== 'succeeded' || unexpected > 0 || failing.length) {
    const detail = failing.length
      ? `：${failing
          .slice(0, 3)
          .map((item) => str(item.title))
          .join('、')}`
      : ''
    push(
      'curated-cases-failed',
      `curated 用例失败 ${Math.max(unexpected, failing.length)} 个${detail}`,
    )
  }
  if (flaky > 0) push('curated-flaky', `curated 有 ${flaky} 个 flaky 用例，需先稳定`)
  if (expected < rules.curatedGateMinCases) {
    push(
      'curated-below-min-cases',
      `curated 实际用例 ${expected} 个，少于门槛 ${rules.curatedGateMinCases} 个`,
    )
  } else if (!failing.length && unexpected === 0 && passed < expected) {
    push('curated-incomplete', `curated 仅 ${passed}/${expected} 用例通过`)
  }
}

function applyFreshness({ evidence, curated, rules, now, push }) {
  const stamps = [evidence?.finishedAt, curated?.finishedAt]
    .map((value) => Date.parse(str(value)))
    .filter((value) => Number.isFinite(value))
  if (!stamps.length) {
    push('evidence-missing', '证据缺少完成时间，无法判断新鲜度')
    return
  }
  const oldest = Math.min(...stamps)
  const ageHours = (Number(now) - oldest) / HOUR_MS
  if (ageHours > rules.evidenceTtlHours) {
    push(
      'evidence-stale',
      `证据已过期 ${ageHours.toFixed(1)} 小时（上限 ${rules.evidenceTtlHours} 小时），请重新运行`,
    )
  }
}

function applyArtifactChange({ artifact, observed, push }) {
  if (!artifact || !observed) return
  const changed = artifactChange(artifact, observed)
  if (changed === 'script') {
    push('artifact-changed', '脚本已变更（scriptHash 不同），需要重新生成并重新 review')
  } else if (changed === 'seed') {
    push('seed-changed', 'seedHash 已变更，证据不可比')
  } else if (changed === 'curated-specs') {
    push('artifact-changed', 'curated spec 已变更，需要重新跑 curated 回归并重新 review')
  }
}

function summaryOfReasons(reasons) {
  const blocking = (reasons || []).filter((item) => item.severity === 'block')
  return blocking.map((item) => item.message).join('；') || '门禁未通过'
}

/** 门禁错误：带 `code` / `status` / `detail`，HTTP 路由只做透传（面板与 CI 读同一个码）。 */
export function gateError(code, message, status = 409, detail = null) {
  const error = new Error(message)
  error.code = code
  error.status = status
  error.detail = detail
  return error
}

function normalizeHistory(history) {
  return (Array.isArray(history) ? history : [])
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({ ...item }))
}

function normalizeRecord(record) {
  const state = GATE_STATES.includes(str(record.state)) ? str(record.state) : 'draft'
  return {
    ...record,
    version: 1,
    state,
    rev: Number(record.rev) || 0,
    history: normalizeHistory(record.history),
    quarantine: Array.isArray(record.quarantine)
      ? record.quarantine.map((item) => ({ ...item }))
      : [],
    reasons: Array.isArray(record.reasons) ? record.reasons : [],
  }
}

function viewOf(record) {
  if (!record) return null
  return {
    stateKey: str(record.stateKey),
    subjectKey: str(record.subjectKey),
    kind: record.kind === 'curated' ? 'curated' : 'generated',
    state: GATE_STATES.includes(str(record.state)) ? str(record.state) : 'draft',
    rev: Number(record.rev) || 0,
    recordedAt: str(record.recordedAt),
    artifact: record.artifact || null,
    baseline: record.baseline || null,
    evidence: record.evidence || null,
    quarantine: Array.isArray(record.quarantine) ? record.quarantine : [],
    reasons: Array.isArray(record.reasons) ? record.reasons : [],
    history: Array.isArray(record.history) ? record.history : [],
    invalidatedAt: str(record.invalidatedAt),
    invalidatedReason: str(record.invalidatedReason),
  }
}

/**
 * 门禁台账：串行化写入（store 无 CAS）、幂等转场、自动失效与 quarantine 记账。
 *
 * 注入项：
 * - `load()` / `save(records)`：整数组读写（`ctx.store` 的 `promotions` 键）。
 * - `locate(subject)`：把 subject 解析成 `{gateKey, subjectKey, kind, generated, curated, curatedSpecs}`，
 *   `generated` / `curated` 是运行快照（可带 `report` 字段）。
 * - `policy()`：当前生效策略（设置变更即时生效）。
 * - `publish(event, payload)`：事件名后缀（`reviewed` / `promoted` / `rollback` / `invalidated` / `evaluated`）。
 */
export function createGateBook({
  load,
  save,
  locate,
  policy,
  publish = async () => {},
  now = () => new Date(),
} = {}) {
  let cache = null
  let chain = Promise.resolve()
  const readPolicy = () => normalizeGatePolicy(typeof policy === 'function' ? policy() : policy)

  // store 是整数组覆盖写：所有变更排进同一条链，读-改-写不会交错丢记录。
  function withLock(task) {
    const result = chain.then(task, task)
    chain = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  async function records() {
    if (cache) return cache
    const stored = await Promise.resolve()
      .then(() => load())
      .catch(() => null)
    cache = Array.isArray(stored)
      ? stored
          .filter((item) => item && typeof item === 'object' && str(item.stateKey))
          .map(normalizeRecord)
      : []
    return cache
  }

  async function flush() {
    await save(JSON.parse(JSON.stringify(cache)))
  }

  function locateOf(subject) {
    return typeof locate === 'function' ? locate(str(subject)) || null : null
  }

  function evidenceOf(run) {
    if (!run) return null
    return evidenceFromRun(run, { report: run.report || null })
  }

  function findRecord(list, gateKey) {
    return list.find((record) => str(record.stateKey) === gateKey) || null
  }

  function replayOf(record, requestId, payload) {
    const entry = (record?.history || []).find((item) => str(item.requestId) === requestId)
    if (!entry) return null
    if (str(entry.payload) && str(entry.payload) !== payload) {
      throw gateError('idempotency-conflict', 'requestId 已用于不同的载荷，拒绝覆盖已有转场', 409, {
        requestId,
      })
    }
    return { gate: viewOf(record), replayed: true }
  }

  function requireActor(actor) {
    const name = str(actor)
    if (!name) throw gateError('gate-actor-required', '缺少 actor：门禁变更必须记录操作人', 400)
    return name
  }

  function requireRequestId(requestId) {
    const value = str(requestId)
    if (!value) {
      throw gateError('gate-request-id-required', '缺少 requestId：门禁变更必须幂等', 400)
    }
    return value
  }

  function pickGenerated(located, runId) {
    const wanted = str(runId)
    if (!wanted) return located?.generated || null
    const candidate = located?.generated
    if (candidate && str(candidate.id) === wanted) return candidate
    const curated = located?.curated
    if (curated && str(curated.id) === wanted) return curated
    return null
  }

  function historyEntry({ from, to, actor, reason, requestId, payload, reasons }) {
    return {
      at: now().toISOString(),
      from,
      to,
      actor,
      reason: str(reason),
      requestId,
      payload,
      reasons: Array.isArray(reasons) ? reasons : [],
    }
  }

  async function list() {
    const all = await records()
    return { gates: all.map(viewOf) }
  }

  /** 同步视图：`/history` 与 `summaryOf` 需要在同步上下文里带出门禁状态。 */
  function peek(gateKey) {
    const key = str(gateKey)
    if (!key) return null
    const record = (cache || []).find((item) => str(item.stateKey) === key)
    return record ? viewOf(record) : null
  }

  async function get(subject) {
    const all = await records()
    const key = str(subject)
    const located = locateOf(key)
    const gateKey = str(located?.gateKey) || key
    const record = findRecord(all, gateKey) || findRecord(all, key)
    if (record) {
      return {
        gate: viewOf(record),
        located: located
          ? {
              gateKey,
              subjectKey: str(located.subjectKey),
              kind: located.kind,
              title: str(located.title),
            }
          : null,
      }
    }
    if (!located || (!located.generated && !located.curated)) {
      throw gateError('gate-subject-missing', `找不到门禁对象: ${key}`, 404, { subject: key })
    }
    // 没有晋升记录就是 draft：不写入任何记录，只在读时派生。
    const generated = evidenceOf(located.generated)
    const curated = evidenceOf(located.curated)
    const observed = observedArtifact({
      generated,
      curated,
      curatedSpecs: located.curatedSpecs,
    })
    const draftPolicy = readPolicy()
    return {
      gate: {
        stateKey: gateKey,
        subjectKey: str(located.subjectKey),
        kind: located.kind === 'curated' ? 'curated' : 'generated',
        state: 'draft',
        rev: 0,
        recordedAt: '',
        artifact: observed,
        baseline: null,
        evidence: { generated, curated },
        quarantine: [],
        reasons: evaluateGate({
          target: 'stable',
          kind: located.kind,
          evidence: generated,
          curated,
          observed,
          policy: draftPolicy,
          now: now().getTime(),
        }).reasons,
        history: [],
        invalidatedAt: '',
        invalidatedReason: '',
        derived: true,
      },
      located: {
        gateKey,
        subjectKey: str(located.subjectKey),
        kind: located.kind,
        title: str(located.title),
      },
    }
  }

  async function review({ subject, actor = '', requestId = '', runId = '', reason = '' } = {}) {
    const name = requireActor(actor)
    const rid = requireRequestId(requestId)
    return withLock(async () => {
      const all = await records()
      const located = locateOf(subject)
      const gateKey = str(located?.gateKey) || str(subject)
      if (!gateKey)
        throw gateError('gate-subject-required', '缺少门禁对象（stateKey / subjectKey）', 400)
      const existing = findRecord(all, gateKey)
      const payload = payloadHash({ action: 'review', subject: gateKey, runId: str(runId) })
      const replay = replayOf(existing, rid, payload)
      if (replay) return replay
      const from = str(existing?.state) || 'draft'
      if (from !== 'draft') {
        throw gateError(
          'gate-transition-invalid',
          `${from} → reviewed 不是允许的流转（回滚请用 rollback）`,
          409,
          { from, to: 'reviewed' },
        )
      }
      const evidence = evidenceOf(pickGenerated(located, runId))
      if (!evidence)
        throw gateError('gate-run-missing', '找不到用于审核的运行记录', 404, { subject: gateKey })
      const curated = evidenceOf(located?.curated)
      const evaluation = evaluateGate({
        target: 'reviewed',
        kind: located?.kind || 'generated',
        evidence,
        curated,
        policy: readPolicy(),
        now: now().getTime(),
      })
      if (evaluation.blocked) {
        throw gateError('gate-blocked', summaryOfReasons(evaluation.reasons), 409, {
          target: 'reviewed',
          state: from,
          reasons: evaluation.reasons,
          evidence: { generated: evidence, curated },
        })
      }
      const record = normalizeRecord({
        ...(existing || {}),
        version: 1,
        stateKey: gateKey,
        subjectKey: str(located?.subjectKey) || str(existing?.subjectKey),
        kind: located?.kind === 'curated' ? 'curated' : 'generated',
        state: 'reviewed',
        rev: (Number(existing?.rev) || 0) + 1,
        recordedAt: now().toISOString(),
        artifact: observedArtifact({
          generated: evidence,
          curated,
          curatedSpecs: located?.curatedSpecs,
        }),
        baseline: existing?.baseline || null,
        evidence: { generated: evidence, curated },
        quarantine: existing?.quarantine || [],
        reasons: evaluation.reasons,
        invalidatedAt: '',
        invalidatedReason: '',
        history: [
          ...(existing?.history || []),
          historyEntry({
            from,
            to: 'reviewed',
            actor: name,
            reason,
            requestId: rid,
            payload,
            reasons: evaluation.reasons,
          }),
        ],
      })
      if (existing) Object.assign(existing, record)
      else all.push(record)
      await flush()
      await publish('reviewed', viewOf(record))
      return { gate: viewOf(record), replayed: false }
    })
  }

  async function promote({ subject, actor = '', requestId = '', runId = '', reason = '' } = {}) {
    const name = requireActor(actor)
    const rid = requireRequestId(requestId)
    return withLock(async () => {
      const all = await records()
      const located = locateOf(subject)
      const gateKey = str(located?.gateKey) || str(subject)
      if (!gateKey)
        throw gateError('gate-subject-required', '缺少门禁对象（stateKey / subjectKey）', 400)
      const record = findRecord(all, gateKey)
      const payload = payloadHash({ action: 'promote', subject: gateKey, runId: str(runId) })
      // 幂等重放要在状态检查之前：成功晋升后重试同一 requestId 必须返回 200 replayed。
      const replay = replayOf(record, rid, payload)
      if (replay) return replay
      if (!record) {
        throw gateError(
          'gate-transition-invalid',
          'draft → stable 不是允许的流转：请先 review',
          409,
          {
            from: 'draft',
            to: 'stable',
          },
        )
      }
      const from = str(record.state)
      if (from !== 'reviewed') {
        throw gateError(
          'gate-transition-invalid',
          `${from} → stable 不是允许的流转（stable 已生效，回滚请用 rollback）`,
          409,
          { from, to: 'stable' },
        )
      }
      const run = pickGenerated(located, runId)
      const evidence = evidenceOf(run)
      if (!evidence)
        throw gateError('gate-run-missing', '找不到用于晋升的运行记录', 404, { subject: gateKey })
      const curated = evidenceOf(located?.curated)
      const observed = observedArtifact({
        generated: evidence,
        curated,
        curatedSpecs: located?.curatedSpecs,
      })
      const evaluation = evaluateGate({
        target: 'stable',
        kind: record.kind,
        evidence,
        curated,
        artifact: record.invalidatedAt ? null : record.artifact,
        observed,
        baseline: record.baseline,
        quarantine: record.quarantine,
        policy: readPolicy(),
        now: now().getTime(),
      })
      if (evaluation.blocked) {
        // 失败原因写回记录供面板展示，但状态与 rev 不变（不得留下"半个 stable"）。
        record.reasons = evaluation.reasons
        record.recordedAt = record.recordedAt || now().toISOString()
        await flush()
        throw gateError('gate-blocked', summaryOfReasons(evaluation.reasons), 409, {
          target: 'stable',
          state: from,
          reasons: evaluation.reasons,
          evidence: { generated: evidence, curated },
        })
      }
      record.state = 'stable'
      record.rev = (Number(record.rev) || 0) + 1
      record.recordedAt = now().toISOString()
      record.artifact = observed
      record.baseline = {
        runId: evidence.runId,
        ratio: num(evidence.coverage?.ratio),
        scriptHash: evidence.scriptHash,
        finishedAt: evidence.finishedAt,
      }
      record.evidence = { generated: evidence, curated }
      record.quarantine = record.quarantine || []
      record.reasons = evaluation.reasons
      record.invalidatedAt = ''
      record.invalidatedReason = ''
      record.history = [
        ...(record.history || []),
        historyEntry({
          from,
          to: 'stable',
          actor: name,
          reason,
          requestId: rid,
          payload,
          reasons: evaluation.reasons,
        }),
      ]
      await flush()
      await publish('promoted', viewOf(record))
      return { gate: viewOf(record), replayed: false }
    })
  }

  async function rollback({ subject, actor = '', requestId = '', reason = '' } = {}) {
    const name = requireActor(actor)
    const rid = requireRequestId(requestId)
    return withLock(async () => {
      const all = await records()
      const located = locateOf(subject)
      const gateKey = str(located?.gateKey) || str(subject)
      const record = findRecord(all, gateKey)
      const payload = payloadHash({ action: 'rollback', subject: gateKey })
      const replay = replayOf(record, rid, payload)
      if (replay) return replay
      if (!record)
        throw gateError('gate-subject-missing', `找不到门禁对象: ${gateKey}`, 404, {
          subject: gateKey,
        })
      const from = str(record.state)
      if (from !== 'stable') {
        throw gateError('gate-transition-invalid', `${from} → reviewed 不是允许的回滚流转`, 409, {
          from,
          to: 'reviewed',
        })
      }
      record.state = 'reviewed'
      record.rev = (Number(record.rev) || 0) + 1
      record.recordedAt = now().toISOString()
      record.invalidatedAt = now().toISOString()
      record.invalidatedReason = 'manual-rollback'
      record.reasons = [
        {
          code: 'manual-rollback',
          severity: 'warn',
          message: `stable 已回滚：${str(reason) || '未填写原因'}`,
        },
      ]
      record.history = [
        ...(record.history || []),
        historyEntry({
          from,
          to: 'reviewed',
          actor: name,
          reason,
          requestId: rid,
          payload,
          reasons: record.reasons,
        }),
      ]
      await flush()
      await publish('rollback', viewOf(record))
      return { gate: viewOf(record), replayed: false }
    })
  }

  /**
   * 运行收尾后的评估落库：把这次运行的 `quality` / run report 压成 `draft` 记录。
   *
   * 只写 `draft`：`draft → reviewed → stable` 仍必须由 actor 显式转场，这里绝不改状态，
   * 所以已有记录（含 stable）只读不动，自动流程不会覆盖人工结论。
   * 幂等：`requestId` 缺省按运行 id 派生，同一运行的重复评估直接重放；
   * 没有质量结论（运行未收尾）时不写盘，不造 0 证据的假记录。
   */
  async function evaluateRun(run, { actor = '', requestId = '', reason = '' } = {}) {
    const name = requireActor(actor)
    const gateKey = gateKeyOf(run || {})
    const evidence = run ? evidenceFromRun(run, { report: run.report || null }) : null
    const rid = str(requestId) || `evaluate:${str(evidence?.runId) || gateKey}`
    return withLock(async () => {
      const all = await records()
      const record = gateKey ? findRecord(all, gateKey) : null
      const skip = (code) => ({ skipped: true, reason: code, gate: record ? viewOf(record) : null })
      if (!gateKey) return skip('no-subject')
      if (!evidence || !str(evidence.quality?.gate)) return skip('no-evidence')
      const payload = payloadHash({
        action: 'evaluate',
        subject: gateKey,
        runId: evidence.runId,
        status: evidence.status,
        scriptHash: evidence.scriptHash,
        failuresHash: evidence.failuresHash,
      })
      const replay = replayOf(record, rid, payload)
      if (replay) return { ...replay, skipped: false }
      if (record && str(record.state) !== 'draft') return skip(`record-${str(record.state)}`)
      const kind = evidence.kind
      const evaluation = evaluateGate({
        target: 'reviewed',
        kind,
        evidence,
        policy: readPolicy(),
        now: now().getTime(),
      })
      const next = normalizeRecord({
        ...(record || {}),
        version: 1,
        stateKey: gateKey,
        subjectKey: str(record?.subjectKey) || str(run.subjectKey) || gateKey,
        kind,
        state: 'draft',
        rev: (Number(record?.rev) || 0) + 1,
        recordedAt: now().toISOString(),
        artifact: observedArtifact({
          generated: kind === 'generated' ? evidence : null,
          curated: kind === 'curated' ? evidence : null,
        }),
        baseline: record?.baseline || null,
        evidence:
          kind === 'curated'
            ? { generated: null, curated: evidence }
            : { generated: evidence, curated: null },
        quarantine: record?.quarantine || [],
        reasons: evaluation.reasons,
        history: [
          ...(record?.history || []),
          historyEntry({
            from: record ? 'draft' : '',
            to: 'draft',
            actor: name,
            reason,
            requestId: rid,
            payload,
            reasons: evaluation.reasons,
          }),
        ],
      })
      if (record) Object.assign(record, next)
      else all.push(next)
      await flush()
      await publish('evaluated', viewOf(next))
      return { gate: viewOf(next), replayed: false, skipped: false }
    })
  }

  /**
   * 运行收尾时记账：产物指纹变化让 stable 自动失效（stable → reviewed），
   * 并把 curated 失败/复核中的用例放进 quarantine。没有记录时保持 draft，不写盘。
   */
  async function observeRun(run) {
    const gateKey = gateKeyOf(run)
    if (!gateKey) return null
    return withLock(async () => {
      const all = await records()
      const record = findRecord(all, gateKey)
      if (!record) return null
      const evidence = evidenceFromRun(run, { report: run.report || null })
      const policyNow = readPolicy()
      let dirty = false
      let event = ''
      const observed = observedArtifact({ generated: evidence })
      const change = record.state === 'stable' ? artifactChange(record.artifact, observed) : ''
      if (change) {
        const message =
          change === 'script'
            ? '脚本已变更（scriptHash 不同），stable 自动失效'
            : change === 'seed'
              ? 'seedHash 已变更，stable 自动失效'
              : 'curated spec 已变更，stable 自动失效'
        record.state = 'reviewed'
        record.rev = (Number(record.rev) || 0) + 1
        record.recordedAt = now().toISOString()
        record.invalidatedAt = record.recordedAt
        record.invalidatedReason = 'artifact-changed'
        record.reasons = [{ code: 'artifact-changed', severity: 'block', message }]
        record.history = [
          ...(record.history || []),
          historyEntry({
            from: 'stable',
            to: 'reviewed',
            actor: 'system',
            reason: 'artifact-changed',
            requestId: '',
            payload: '',
            reasons: record.reasons,
          }),
        ]
        dirty = true
        event = 'invalidated'
      }
      if (record.kind === 'curated' && evidence?.kind === 'curated') {
        const { quarantine, changed } = applyQuarantine(record.quarantine, evidence, policyNow)
        if (changed) {
          record.quarantine = quarantine
          dirty = true
        }
      }
      if (dirty) {
        await flush()
        if (event) await publish(event, viewOf(record))
        return viewOf(record)
      }
      return null
    })
  }

  return {
    async ready() {
      await records()
      return true
    },
    list,
    get,
    peek,
    review,
    promote,
    rollback,
    evaluateRun,
    observeRun,
  }
}

/**
 * Quarantine 记账：本次失败的用例进入隔离；已隔离用例连续
 * `quarantineGreenRuns` 次通过后自动解除。
 */
function applyQuarantine(quarantine, evidence, policy) {
  const entries = (Array.isArray(quarantine) ? quarantine : []).map((item) => ({ ...item }))
  const cases = Array.isArray(evidence.caseResults) ? evidence.caseResults : []
  const byTitle = new Map(cases.map((item) => [str(item.title), item]))
  let changed = false
  for (const entry of entries) {
    const current = byTitle.get(str(entry.case))
    if (!current) continue
    const streak = current.status === 'passed' ? (Number(entry.greenStreak) || 0) + 1 : 0
    if (streak !== (Number(entry.greenStreak) || 0)) {
      entry.greenStreak = streak
      changed = true
    }
  }
  const kept = entries.filter(
    (entry) => (Number(entry.greenStreak) || 0) < policy.quarantineGreenRuns,
  )
  if (kept.length !== entries.length) changed = true
  const now = new Date().toISOString()
  for (const item of cases) {
    if (str(item.status) !== 'failed') continue
    const title = str(item.title)
    if (!title || kept.some((entry) => str(entry.case) === title)) continue
    kept.push({
      case: title,
      at: now,
      runId: str(evidence.runId),
      reason: 'failed',
      greenStreak: 0,
    })
    changed = true
  }
  return { quarantine: kept, changed }
}
