import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createHarness,
  startHttpServer,
  waitFor,
} from '@trellis-board/test-support/plugin-runtime.js'
import {
  DEFAULT_GATE_POLICY,
  createGateBook,
  evaluateGate,
  evidenceFromRun,
  failureAttribution,
  normalizeGatePolicy,
  readRunReport,
} from '../server/services/gate.js'
import {
  appConfig,
  writeAppTree,
  writeFakeScenario,
  writePlaywrightControl,
} from './fixtures/app-fixtures.js'

const ID = 'scenario-copilot'
const MODULE = fileURLToPath(new URL('../index.js', import.meta.url))
const NOW = '2026-12-10T07:40:00.000Z'
const NOW_MS = Date.parse(NOW)

const curatedCases = (count = 10, overrides = {}) =>
  Array.from({ length: count }, (_, index) => ({
    title: `curated-case-${index + 1}`,
    status: overrides.status ?? 'passed',
  }))

/** 全绿基线：逐项关掉一个条件即可测对应阻断码。 */
function gateInput(overrides = {}) {
  const { evidence: evidenceOverride, curated: curatedOverride, ...rest } = overrides
  const curated =
    curatedOverride === null
      ? null
      : {
          runId: 'cu-1',
          kind: 'curated',
          status: 'succeeded',
          expected: 10,
          unexpected: 0,
          flaky: 0,
          caseResults: curatedCases(10),
          finishedAt: NOW,
          ...(curatedOverride || {}),
        }
  const evidence = {
    runId: 'sc-1',
    kind: 'generated',
    status: 'succeeded',
    finishedAt: NOW,
    scriptHash: 'script-1',
    coverage: { ratio: 0.75, basis: 'executed', source: 'report' },
    failures: [],
    seedHash: 'seed-aaaa',
    mutatedReadOnly: [],
    quality: { gate: 'passed', experimental: true, reasons: [] },
    ...(evidenceOverride || {}),
  }
  return {
    target: 'stable',
    kind: 'generated',
    artifact: { scriptHash: 'script-1', seedHash: 'seed-aaaa', curatedSpecs: [] },
    observed: { scriptHash: 'script-1', seedHash: 'seed-aaaa', curatedSpecs: [] },
    baseline: null,
    quarantine: [],
    policy: { curatedGateMinCases: 10 },
    now: NOW_MS,
    ...rest,
    evidence,
    curated,
  }
}

const codes = (result) => result.reasons.map((reason) => reason.code)
const blocking = (result) =>
  result.reasons.filter((reason) => reason.severity === 'block').map((reason) => reason.code)

test('门禁门槛：覆盖率 0.699 拦截、0.700 通过；静态口径一律拦截', () => {
  const below = evaluateGate(
    gateInput({ evidence: { coverage: { ratio: 0.699, basis: 'executed' } } }),
  )
  assert.equal(below.blocked, true)
  assert.deepEqual(blocking(below), ['coverage-below-threshold'])
  assert.match(below.reasons[0].message, /69\.9%/)

  const exact = evaluateGate(
    gateInput({ evidence: { coverage: { ratio: 0.7, basis: 'executed' } } }),
  )
  assert.equal(exact.blocked, false, JSON.stringify(exact.reasons))

  // 静态口径不能作门禁证据：boost 到 100% 也拦。
  const staticBasis = evaluateGate(
    gateInput({ evidence: { coverage: { ratio: 0.99, basis: 'static' } } }),
  )
  assert.equal(staticBasis.blocked, true)
  assert.deepEqual(blocking(staticBasis), ['coverage-not-executed'])

  const unknown = evaluateGate(
    gateInput({ evidence: { coverage: { ratio: null, basis: 'executed' } } }),
  )
  assert.ok(blocking(unknown).includes('coverage-unknown'))

  // 策略可配：阈值调到 0.60 后 0.699 通过。
  const relaxed = evaluateGate(
    gateInput({
      evidence: { coverage: { ratio: 0.699, basis: 'executed' } },
      policy: { curatedGateMinCases: 10, generatedRatio: 0.6 },
    }),
  )
  assert.equal(relaxed.blocked, false, JSON.stringify(relaxed.reasons))
  assert.equal(DEFAULT_GATE_POLICY.generatedRatio, 0.7)
  // 面板/设置写入的比例必须夹到 0–1，手滑输 3 不能把阈值放大。
  assert.equal(normalizeGatePolicy({ generatedRatio: 3 }).generatedRatio, 1)
  assert.equal(normalizeGatePolicy({ generatedDelta: -1 }).generatedDelta, 0)
})

test('门禁增量：+30pp 只在 scriptHash 相同、且绝对阈值未达标时生效', () => {
  const pass = (ratio, baseline) =>
    evaluateGate(
      gateInput({
        evidence: { coverage: { ratio, basis: 'executed' } },
        baseline,
      }),
    )
  const baseline30 = { ratio: 0.3, scriptHash: 'script-1' }

  // 绝对阈值已达 0.75：基线多少都通过（阈值是 `||`）。
  assert.equal(pass(0.75, { ratio: 0.45, scriptHash: 'script-1' }).blocked, false)

  // 绝对未达 0.70，靠 +30pp 增量过：0.3 → 0.6 刚好 +30pp，浮点边界不能算成 >30pp。
  const edge = pass(0.6, baseline30)
  assert.equal(edge.blocked, false, JSON.stringify(edge.reasons))

  const justUnder = pass(0.5999, baseline30)
  assert.equal(justUnder.blocked, true)
  assert.deepEqual(blocking(justUnder), ['coverage-below-threshold'])
  assert.match(justUnder.reasons[0].message, /\+30\.0pp/)

  // 无基线时增量不生效：只能按绝对阈值。
  const noBaseline = pass(0.5, null)
  assert.equal(noBaseline.blocked, true)
  assert.match(noBaseline.reasons[0].message, /无可用基线/)

  // 脚本变了（scriptHash 不同）时增量不可比：0.55 相对 0.20 的 +35pp 不算数。
  const changedScript = pass(0.55, { ratio: 0.2, scriptHash: 'script-0' })
  assert.equal(changedScript.blocked, true)
  assert.match(changedScript.reasons[0].message, /scriptHash 不同/)
  // 同样的比值，脚本一致时按 +35pp 通过。
  assert.equal(pass(0.55, { ratio: 0.2, scriptHash: 'script-1' }).blocked, false)

  // 绝对阈值优先：0.72 已过 0.70，即使较 0.80 的基线是 -8pp 也通过。
  assert.equal(pass(0.72, { ratio: 0.8, scriptHash: 'script-1' }).blocked, false)
})

test('门禁种子：seed 变更 / 未声明 / 只读行被改写都拦 stable', () => {
  const changed = evaluateGate(gateInput({ evidence: { seedHash: 'seed-bbbb' } }))
  assert.equal(changed.blocked, true)
  assert.deepEqual(blocking(changed), ['seed-changed'])
  assert.match(changed.reasons[0].message, /seed-aaaa/)
  assert.match(changed.reasons[0].message, /seed-bbbb/)

  const undeclared = evaluateGate(gateInput({ evidence: { seedHash: '' }, artifact: {} }))
  assert.deepEqual(blocking(undeclared), ['seed-not-declared'])

  // 明确关闭 gateRequireSeedHash 时降级为提示。
  const lenient = evaluateGate(
    gateInput({ evidence: { seedHash: '' }, artifact: {}, policy: { requireSeedHash: false } }),
  )
  assert.equal(lenient.blocked, false)
  assert.ok(codes(lenient).includes('seed-not-declared'))
  assert.equal(
    lenient.reasons.find((reason) => reason.code === 'seed-not-declared').severity,
    'warn',
  )

  const mutated = evaluateGate(gateInput({ evidence: { mutatedReadOnly: ['sample_table'] } }))
  assert.deepEqual(blocking(mutated), ['seed-mutated'])
})

test('门禁失败分类：PRODUCT_BUG 拦截，PRODUCT_BUG_SUSPECTED 只提示，UNKNOWN 只拦 stable，其它只提示', () => {
  const failures = (...categories) =>
    categories.map((category, index) => ({ testTitle: `用例 ${index + 1}`, category }))

  const productBug = evaluateGate(gateInput({ evidence: { failures: failures('PRODUCT_BUG') } }))
  assert.deepEqual(blocking(productBug), ['open-product-bug'])
  assert.match(productBug.reasons[0].message, /用例 1/)

  // 疑似产品 bug 需人工复核，不阻断 stable / reviewed。
  const suspectedStable = evaluateGate(
    gateInput({ evidence: { failures: failures('PRODUCT_BUG_SUSPECTED') } }),
  )
  assert.equal(suspectedStable.blocked, false, JSON.stringify(suspectedStable.reasons))
  assert.deepEqual(codes(suspectedStable), ['suspected-product-bug'])
  assert.equal(suspectedStable.reasons[0].severity, 'warn')
  assert.match(suspectedStable.reasons[0].message, /待人工复核/)
  assert.match(suspectedStable.reasons[0].message, /用例 1/)

  const suspectedReviewed = evaluateGate(
    gateInput({
      target: 'reviewed',
      curated: null,
      evidence: { failures: failures('PRODUCT_BUG_SUSPECTED') },
    }),
  )
  assert.equal(suspectedReviewed.blocked, false, JSON.stringify(suspectedReviewed.reasons))
  assert.equal(
    suspectedReviewed.reasons.find((reason) => reason.code === 'suspected-product-bug').severity,
    'warn',
  )

  // 确认项与疑似项并存：只有 PRODUCT_BUG 拦截，且两个分类不被混算成同一个计数。
  const mixed = evaluateGate(
    gateInput({ evidence: { failures: failures('PRODUCT_BUG', 'PRODUCT_BUG_SUSPECTED') } }),
  )
  assert.deepEqual(blocking(mixed), ['open-product-bug'])
  assert.deepEqual(codes(mixed), ['open-product-bug', 'suspected-product-bug'])
  assert.match(mixed.reasons[0].message, /1 个 PRODUCT_BUG/)
  assert.match(mixed.reasons[1].message, /1 个疑似产品 bug/)

  const envBlocked = evaluateGate(gateInput({ evidence: { failures: failures('ENV_BLOCKED') } }))
  assert.deepEqual(blocking(envBlocked), ['env-blocked'])

  const warnings = evaluateGate(
    gateInput({ evidence: { failures: failures('FLOW_DRIFT', 'FIXTURE_MISSING') } }),
  )
  assert.equal(warnings.blocked, false, JSON.stringify(warnings.reasons))
  assert.deepEqual(codes(warnings), ['flow-drift', 'fixture-missing'])

  const unknownStable = evaluateGate(gateInput({ evidence: { failures: failures('UNKNOWN') } }))
  assert.deepEqual(blocking(unknownStable), ['unknown-failure'])

  const unknownReviewed = evaluateGate(
    gateInput({
      target: 'reviewed',
      evidence: { failures: failures('UNKNOWN') },
    }),
  )
  assert.equal(unknownReviewed.blocked, false, JSON.stringify(unknownReviewed.reasons))
  assert.equal(
    unknownReviewed.reasons.find((reason) => reason.code === 'unknown-failure').severity,
    'warn',
  )

  // reviewed 只要求运行自身门槛通过：PRODUCT_BUG 仍拦，curated 不参与评审。
  const reviewedBug = evaluateGate(
    gateInput({
      target: 'reviewed',
      evidence: { failures: failures('PRODUCT_BUG') },
      curated: null,
    }),
  )
  assert.deepEqual(blocking(reviewedBug), ['open-product-bug'])
  assert.equal(evaluateGate(gateInput({ target: 'reviewed', curated: null })).blocked, false)
})

test('门禁失败归因：证据保留 reason/stepId/errorContext，evaluateGate 输出 failureAttribution', () => {
  const evidence = evidenceFromRun({
    id: 'run-attribution',
    kind: 'generated',
    status: 'failed',
    quality: { gate: 'failed', experimental: false, reasons: [] },
    failures: [
      {
        testTitle: '用例 1',
        category: 'PRODUCT_BUG',
        owner: 'product',
        reason: '页面缺少保存按钮',
        stepId: 'step-3',
        tracePath: '/tmp/trace.zip',
      },
      {
        testTitle: '用例 2',
        category: 'product_bug_suspected',
        owner: 'product',
        reason: '断言超时',
        stepId: 'step-5',
        errorContextPath: '/tmp/error-context.json',
      },
    ],
  })
  // 分类大小写归一后，疑似项不会被当成确认项。
  assert.equal(evidence.failures[1].category, 'PRODUCT_BUG_SUSPECTED')
  assert.equal(evidence.failures[0].reason, '页面缺少保存按钮')
  assert.equal(evidence.failures[0].stepId, 'step-3')
  assert.equal(evidence.failures[0].hasTrace, true)
  assert.equal(evidence.failures[0].hasErrorContext, false)
  assert.equal(evidence.failures[1].hasTrace, false)
  assert.equal(evidence.failures[1].hasErrorContext, true)
  // failuresHash 仍按 testTitle::category 计算：分类变化会改指纹。
  assert.equal(evidence.failuresHash.length, 16)

  const evaluation = evaluateGate(gateInput({ evidence: { failures: evidence.failures } }))
  assert.deepEqual(blocking(evaluation), ['open-product-bug'])
  assert.deepEqual(
    evaluation.failureAttribution.map((item) => [
      item.category,
      item.reason,
      item.stepId,
      item.hasTrace,
      item.hasErrorContext,
    ]),
    [
      ['PRODUCT_BUG', '页面缺少保存按钮', 'step-3', true, false],
      ['PRODUCT_BUG_SUSPECTED', '断言超时', 'step-5', false, true],
    ],
  )

  // 原始（未经 evidenceFromRun 归一）失败项：有 tracePath / errorContextPath 即算有证据。
  assert.deepEqual(
    failureAttribution([
      { testTitle: '用例 3', category: 'product_bug_suspected', owner: 'product', tracePath: '/t' },
      { testTitle: '无分类', category: '' },
    ]),
    [
      {
        testTitle: '用例 3',
        category: 'PRODUCT_BUG_SUSPECTED',
        owner: 'product',
        reason: '',
        stepId: '',
        hasTrace: true,
        hasErrorContext: false,
      },
    ],
  )
})

test('门禁空壳用例与大纲一致性：hollow-cases / outline-evidence-mismatch 一律拦截', () => {
  const hollowEvidence = {
    quality: {
      gate: 'failed',
      experimental: false,
      reasons: [
        {
          code: 'hollow-cases',
          severity: 'block',
          message: '空壳用例 1 个（无可执行代码，已按失败处理：CASE-009）',
        },
      ],
      hollowCases: [{ caseId: 'CASE-009', title: 'CASE-009 列表联动' }],
    },
  }
  const hollow = evaluateGate(gateInput({ evidence: hollowEvidence }))
  assert.equal(hollow.blocked, true)
  assert.deepEqual(blocking(hollow), ['hollow-cases'])
  assert.match(hollow.reasons[0].message, /CASE-009/)

  // 即使旧证据把 quality.gate 报成 passed，只要带 hollowCases 就不能放行。
  const legacy = evaluateGate(
    gateInput({
      evidence: {
        quality: {
          gate: 'passed',
          experimental: true,
          reasons: [],
          hollowCases: [{ caseId: 'CASE-009', title: 'CASE-009 列表联动' }],
        },
      },
    }),
  )
  assert.deepEqual(blocking(legacy), ['hollow-cases'])

  // reviewed 阶段同样拦截空壳用例（不是只拦 stable）。
  const reviewedHollow = evaluateGate(
    gateInput({ target: 'reviewed', curated: null, evidence: hollowEvidence }),
  )
  assert.deepEqual(blocking(reviewedHollow), ['hollow-cases'])

  // 大纲一致性硬矛盾进入证据后同样拦截。
  const outlineBlocked = evaluateGate(
    gateInput({
      evidence: {
        outlineIssues: [
          {
            code: 'weareint-class-unknown',
            severity: 'block',
            message: '大纲类 .ve-pagination 不存在于 weareint-web-tools',
          },
        ],
      },
    }),
  )
  assert.deepEqual(blocking(outlineBlocked), ['outline-evidence-mismatch'])
  assert.match(outlineBlocked.reasons[0].message, /ve-pagination/)
})

test('门禁 curated：N/N 与最少用例数、失败用例、flaky、缺失证据', () => {
  const green = evaluateGate(gateInput())
  assert.equal(green.blocked, false, JSON.stringify(green.reasons))

  const failed = evaluateGate(
    gateInput({
      curated: {
        expected: 10,
        unexpected: 1,
        caseResults: [...curatedCases(9), { title: 'run-001 示例分类', status: 'failed' }],
      },
    }),
  )
  assert.deepEqual(blocking(failed), ['curated-cases-failed'])
  assert.match(failed.reasons[0].message, /run-001/)

  const belowMin = evaluateGate(
    gateInput({
      curated: { expected: 8, caseResults: curatedCases(8) },
      policy: { curatedGateMinCases: 10 },
    }),
  )
  assert.deepEqual(blocking(belowMin), ['curated-below-min-cases'])
  assert.match(belowMin.reasons[0].message, /8 个，少于门槛 10 个/)

  const flaky = evaluateGate(gateInput({ curated: { flaky: 1 } }))
  assert.deepEqual(blocking(flaky), ['curated-flaky'])

  const missing = evaluateGate(gateInput({ curated: null }))
  assert.deepEqual(blocking(missing), ['curated-missing'])
})

test('门禁其余拦截项：证据过期、产物指纹变更、隔离用例', () => {
  const stale = evaluateGate(
    gateInput({
      now: NOW_MS + 73 * 3_600_000,
      policy: { curatedGateMinCases: 10, evidenceTtlHours: 72 },
    }),
  )
  assert.deepEqual(blocking(stale), ['evidence-stale'])

  const artifactChanged = evaluateGate(
    gateInput({
      evidence: { scriptHash: 'script-2' },
      observed: { scriptHash: 'script-2', seedHash: 'seed-aaaa', curatedSpecs: [] },
    }),
  )
  assert.deepEqual(blocking(artifactChanged), ['artifact-changed'])

  const quarantined = evaluateGate(
    gateInput({ quarantine: [{ case: 'curated-case-1', at: NOW, runId: 'cu-1' }] }),
  )
  assert.deepEqual(blocking(quarantined), ['quarantined-cases'])
  assert.match(quarantined.reasons[0].message, /curated-case-1/)
})

// ── evaluateRun（运行收尾自动落库）单元测试 ──────────────────────────────

const STATE_KEY = 'requirement:101::outline-a.md'

/** 内存版门禁台账：把 `ctx.store` 的 promotions 换成闭包变量，直接验证 evaluateRun。 */
function memoryBook({ policy = {}, seeded = null } = {}) {
  let saved = seeded
  let saves = 0
  const book = createGateBook({
    load: async () => saved,
    save: async (records) => {
      saved = records
      saves += 1
    },
    locate: () => null,
    policy: () => policy,
    now: () => new Date(NOW),
  })
  return { book, saved: () => saved, saveCount: () => saves }
}

/** 已收尾且带质量结论的运行（evaluateRun 的唯一输入）。 */
const finishedRun = (overrides = {}) => ({
  id: 'sc-1',
  kind: 'generated',
  status: 'experimental',
  stateKey: STATE_KEY,
  subjectKey: 'requirement:101',
  startedAt: NOW,
  finishedAt: NOW,
  quality: { gate: 'passed', experimental: true, reasons: [] },
  coverage: { ratio: 0.8, basis: 'executed', source: 'report' },
  coverageBasis: 'executed',
  scriptHash: 'script-1',
  failures: [],
  caseResults: [{ title: 'CASE-001 示例', status: 'passed' }],
  fixtures: { seedHash: 'seed-aaaa' },
  ...overrides,
})

/** 人工晋升后的记录形状（evaluateRun 不得改它的状态）。 */
const stableRecord = (overrides = {}) => ({
  version: 1,
  stateKey: STATE_KEY,
  subjectKey: 'requirement:101',
  kind: 'generated',
  state: 'stable',
  rev: 2,
  recordedAt: NOW,
  artifact: { scriptHash: 'script-1', seedHash: 'seed-aaaa', curatedSpecs: [] },
  baseline: { runId: 'sc-1', ratio: 0.8, scriptHash: 'script-1', finishedAt: NOW },
  evidence: { generated: null, curated: null },
  quarantine: [],
  reasons: [],
  history: [
    {
      at: NOW,
      from: 'reviewed',
      to: 'stable',
      actor: 'kanyifei',
      reason: '验收通过',
      requestId: 'req-promote-1',
      payload: 'payload',
      reasons: [],
    },
  ],
  ...overrides,
})

test('门禁评估落库：首次评估写入 draft，重复评估幂等，新运行刷新证据', async () => {
  const { book, saved, saveCount } = memoryBook()
  const first = await book.evaluateRun(finishedRun(), { actor: 'system', reason: 'run-finished' })
  assert.equal(first.skipped, false)
  assert.equal(first.replayed, false)
  assert.equal(first.gate.state, 'draft')
  assert.equal(first.gate.rev, 1)
  assert.equal(first.gate.evidence.generated.runId, 'sc-1')
  assert.equal(first.gate.evidence.curated, null)
  assert.equal(first.gate.history.length, 1)
  assert.equal(first.gate.history[0].actor, 'system')
  assert.equal(first.gate.history[0].to, 'draft')
  assert.equal(saved().length, 1)
  assert.equal(saved()[0].state, 'draft')
  assert.equal(saveCount(), 1)

  // 同一运行重复评估：requestId 由 runId 派生 → 重放，不写盘、不涨 rev。
  const replay = await book.evaluateRun(finishedRun(), { actor: 'system', reason: 'run-finished' })
  assert.equal(replay.replayed, true)
  assert.equal(replay.skipped, false)
  assert.equal(replay.gate.rev, 1)
  assert.equal(replay.gate.history.length, 1)
  assert.equal(saveCount(), 1)

  // 同一 subject 的新运行：draft 跟着最新证据走，但不越过 reviewed。
  const next = await book.evaluateRun(finishedRun({ id: 'sc-2', scriptHash: 'script-2' }), {
    actor: 'system',
  })
  assert.equal(next.gate.state, 'draft')
  assert.equal(next.gate.rev, 2)
  assert.equal(next.gate.evidence.generated.runId, 'sc-2')
  assert.equal(saved().length, 1)

  // 门禁变更必须留 actor（自动流程传 system，不能传空）。
  await assert.rejects(
    () => book.evaluateRun(finishedRun({ id: 'sc-3' })),
    (error) => error.code === 'gate-actor-required' && error.status === 400,
  )
})

test('门禁评估落库：已有 reviewed/stable 记录时只回读，不覆盖人工结论', async () => {
  const { book, saved, saveCount } = memoryBook({ seeded: [stableRecord()] })
  const blockedRun = finishedRun({
    id: 'sc-9',
    status: 'failed',
    quality: { gate: 'failed', experimental: true, reasons: [] },
  })
  const onStable = await book.evaluateRun(blockedRun, { actor: 'system' })
  assert.equal(onStable.skipped, true)
  assert.equal(onStable.reason, 'record-stable')
  assert.equal(onStable.gate.state, 'stable')
  assert.equal(onStable.gate.rev, 2)
  assert.equal(saveCount(), 0)
  assert.equal(saved()[0].state, 'stable')
  assert.equal(saved()[0].rev, 2)
  assert.equal(saved()[0].history.length, 1)

  const reviewed = memoryBook({ seeded: [stableRecord({ state: 'reviewed', rev: 1 })] })
  const onReviewed = await reviewed.book.evaluateRun(blockedRun, { actor: 'system' })
  assert.equal(onReviewed.skipped, true)
  assert.equal(onReviewed.reason, 'record-reviewed')
  assert.equal(onReviewed.gate.state, 'reviewed')
  assert.equal(reviewed.saveCount(), 0)
})

test('门禁评估落库：无质量结论 / 无 subject 时不写假记录', async () => {
  const { book, saved, saveCount } = memoryBook()
  const noQuality = await book.evaluateRun(
    { id: 'sc-9', stateKey: STATE_KEY, subjectKey: 'requirement:101', status: 'running' },
    { actor: 'system' },
  )
  assert.equal(noQuality.skipped, true)
  assert.equal(noQuality.reason, 'no-evidence')
  assert.equal(noQuality.gate, null)

  const noSubject = await book.evaluateRun(finishedRun({ stateKey: '', subjectKey: '' }), {
    actor: 'system',
  })
  assert.equal(noSubject.skipped, true)
  assert.equal(noSubject.reason, 'no-subject')

  assert.equal(saveCount(), 0)
  assert.equal(saved(), null)
})

// ── HTTP / 台账集成测试 ───────────────────────────────────────────────────

async function startPlugin(config) {
  const harness = await createHarness({
    plugins: [{ id: ID, module: MODULE, enabled: true, config }],
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  const state = harness.supervisor.plugins.get(ID)
  assert.equal(state.status, 'running', `${ID} 未运行: ${state.lastError}`)
  return { harness, http }
}

async function getJson(baseUrl, route) {
  const response = await fetch(`${baseUrl}/api/plugins/${ID}${route}`)
  return { status: response.status, body: await response.json() }
}

async function postJson(baseUrl, route, body) {
  const response = await fetch(`${baseUrl}/api/plugins/${ID}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

async function waitRun(baseUrl, id) {
  let latest = null
  const settled = await waitFor(
    async () => {
      const { body } = await getJson(baseUrl, `/run?id=${id}`)
      latest = body.run
      return ['experimental', 'failed', 'succeeded'].includes(latest?.status)
    },
    { timeoutMs: 20_000, intervalMs: 50 },
  )
  assert.ok(settled, `运行 ${id} 未到终态: ${JSON.stringify(latest)}`)
  return latest
}

function rewriteControl(fake, control) {
  fs.writeFileSync(
    path.join(fake.root, 'control.json'),
    JSON.stringify({ ...control, workDir: fake.workDir }, null, 2),
    'utf8',
  )
}

test('门禁台账：draft → reviewed → stable → 产物变更自动失效', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-gate-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir, { scriptHash: 'script-aaa', seedHash: 'seed-aaaa' })
  writePlaywrightControl(tree.specDir, { traceFile: path.join(dir, 'playwright-trace.txt') })
  const { harness, http } = await startPlugin(
    // curated 夹具是 4 个用例，门禁用例门槛在这里对齐到 4。
    appConfig({ dir, ...tree, fake, overrides: { curatedGateMinCases: 4 } }),
  )
  try {
    // 1) curated 证据：4/4 通过。
    const curated = await postJson(http.baseUrl, '/regressions/curated', {})
    assert.equal(curated.status, 202)
    const curatedRun = await waitRun(http.baseUrl, curated.body.run.id)
    assert.equal(curatedRun.status, 'succeeded')
    assert.equal(curatedRun.stats.expected, 4)

    // 2) 生成证据（executed 覆盖率 + seed 已声明）。
    const started = await postJson(http.baseUrl, '/runs', {
      requirementId: '101',
      title: '需求 101',
      outline: 'outline-a.md',
      noRun: true,
    })
    assert.equal(started.status, 202)
    const run = await waitRun(http.baseUrl, started.body.run.id)
    assert.equal(run.coverageBasis, 'executed')
    assert.equal(run.fixtures.seedHash, 'seed-aaaa')
    const subject = run.stateKey
    assert.ok(subject.endsWith('outline-a.md'), subject)

    // 3) 运行收尾已自动写入 draft 记录（actor=system），读取不再走派生 draft。
    const draft = await getJson(http.baseUrl, `/gates?subject=${encodeURIComponent(subject)}`)
    assert.equal(draft.status, 200)
    assert.equal(draft.body.gate.state, 'draft')
    assert.equal(draft.body.gate.rev, 1)
    assert.equal(draft.body.gate.history.at(-1).actor, 'system')
    assert.equal(draft.body.gate.history.at(-1).reason, 'run-finished')
    assert.equal(draft.body.gate.derived, undefined)

    const listed = await getJson(http.baseUrl, '/gates')
    assert.equal(listed.status, 200)
    // curated 与 generated 两条运行都已自动落库，且都停在 draft。
    assert.ok(listed.body.gates.length >= 2, JSON.stringify(listed.body.gates))
    assert.ok(
      listed.body.gates.every((gate) => gate.state === 'draft'),
      JSON.stringify(listed.body.gates.map((gate) => gate.state)),
    )
    assert.ok(
      listed.body.gates.some((gate) => gate.stateKey === subject),
      JSON.stringify(listed.body.gates.map((gate) => gate.stateKey)),
    )
    assert.equal(listed.body.policy.generatedRatio, 0.7)
    assert.equal(listed.body.policy.curatedGateMinCases, 4)

    // 4) 门禁变更必须带 actor。
    const noActor = await postJson(http.baseUrl, '/gates/review', { subject })
    assert.equal(noActor.status, 400)
    assert.equal(noActor.body.code, 'gate-actor-required')

    const reviewed = await postJson(http.baseUrl, '/gates/review', {
      subject,
      actor: 'kanyifei',
      requestId: 'req-review-1',
    })
    assert.equal(reviewed.status, 200)
    assert.equal(reviewed.body.gate.state, 'reviewed')
    assert.equal(reviewed.body.replayed, false)

    // 5) draft 阶段不能直接晋升。
    const skip = await postJson(http.baseUrl, '/gates/rollback', {
      subject,
      actor: 'kanyifei',
      requestId: 'req-rollback-0',
    })
    assert.equal(skip.status, 409)
    assert.equal(skip.body.code, 'gate-transition-invalid')

    const promoted = await postJson(http.baseUrl, '/gates/promote', {
      subject,
      actor: 'kanyifei',
      requestId: 'req-promote-1',
    })
    assert.equal(promoted.status, 200, JSON.stringify(promoted.body))
    assert.equal(promoted.body.gate.state, 'stable')
    // rev：自动 draft 1 → review 2 → promote 3。
    assert.equal(promoted.body.gate.rev, 3)
    assert.equal(promoted.body.gate.baseline.scriptHash, 'script-aaa')

    // /history 的 gate 字段是追加的，不改既有字段。
    const history = await getJson(http.baseUrl, '/history')
    const listedRun = history.body.runs.find((item) => item.id === run.id)
    assert.equal(listedRun.gate.state, 'stable')
    assert.equal(listedRun.runReportPath, run.runReportPath)

    // 6) 产物变更（scriptHash）+ 新产品缺陷 → stable 自动失效为 reviewed。
    rewriteControl(fake, { scriptHash: 'script-bbb', seedHash: 'seed-aaaa', fail: true })
    const second = await postJson(http.baseUrl, '/runs', {
      requirementId: '101',
      title: '需求 101',
      outline: 'outline-a.md',
      noRun: true,
    })
    assert.equal(second.status, 202)
    await waitRun(http.baseUrl, second.body.run.id)

    const invalidated = await getJson(http.baseUrl, `/gates?subject=${encodeURIComponent(subject)}`)
    assert.equal(invalidated.body.gate.state, 'reviewed')
    assert.equal(invalidated.body.gate.invalidatedReason, 'artifact-changed')
    assert.equal(invalidated.body.gate.invalidatedAt.length > 0, true)
    assert.equal(invalidated.body.gate.history.at(-1).actor, 'system')

    // 7) 带着失败证据晋升 → 409 + 原因码，状态与 rev 不变。
    const beforeRev = invalidated.body.gate.rev
    const blocked = await postJson(http.baseUrl, '/gates/promote', {
      subject,
      actor: 'kanyifei',
      requestId: 'req-promote-2',
    })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'gate-blocked')
    const codes = blocked.body.detail.reasons.map((reason) => reason.code)
    // 产物已变、带新红灯的运行：晋升被失败分类拦住，不靠指纹比对兜底。
    assert.ok(codes.includes('open-product-bug'), JSON.stringify(codes))

    const unchanged = await getJson(http.baseUrl, `/gates?subject=${encodeURIComponent(subject)}`)
    assert.equal(unchanged.body.gate.state, 'reviewed')
    assert.equal(unchanged.body.gate.rev, beforeRev)
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('门禁幂等与并发：同一 requestId 只转场一次，载荷不同则冲突', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-gate-idem-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir, { scriptHash: 'script-aaa', seedHash: 'seed-aaaa' })
  writePlaywrightControl(tree.specDir, { traceFile: path.join(dir, 'playwright-trace.txt') })
  const { harness, http } = await startPlugin(
    appConfig({ dir, ...tree, fake, overrides: { curatedGateMinCases: 4 } }),
  )
  try {
    const curated = await postJson(http.baseUrl, '/regressions/curated', {})
    await waitRun(http.baseUrl, curated.body.run.id)
    const started = await postJson(http.baseUrl, '/runs', {
      requirementId: '202',
      title: '需求 202',
      outline: 'outline-a.md',
      noRun: true,
    })
    const run = await waitRun(http.baseUrl, started.body.run.id)
    const subject = run.stateKey

    const first = await postJson(http.baseUrl, '/gates/review', {
      subject,
      actor: 'kanyifei',
      requestId: 'req-1',
    })
    assert.equal(first.status, 200)
    const replay = await postJson(http.baseUrl, '/gates/review', {
      subject,
      actor: 'kanyifei',
      requestId: 'req-1',
    })
    assert.equal(replay.status, 200)
    assert.equal(replay.body.replayed, true)
    const record = await getJson(http.baseUrl, `/gates?subject=${encodeURIComponent(subject)}`)
    // 自动 draft（evaluate）+ 本次 review：两条 history，rev 2。
    assert.equal(record.body.gate.history.length, 2)
    assert.equal(record.body.gate.rev, 2)

    // 同一个 requestId 换了 runId → 载荷不同，拒绝覆盖。
    const conflict = await postJson(http.baseUrl, '/gates/review', {
      subject,
      actor: 'kanyifei',
      requestId: 'req-1',
      runId: 'sc-other',
    })
    assert.equal(conflict.status, 409)
    assert.equal(conflict.body.code, 'idempotency-conflict')

    // 并发晋升：串行写入保证只有一次转场成功。
    const results = await Promise.all([
      postJson(http.baseUrl, '/gates/promote', { subject, actor: 'a', requestId: 'req-promote-a' }),
      postJson(http.baseUrl, '/gates/promote', { subject, actor: 'b', requestId: 'req-promote-b' }),
    ])
    const statuses = results.map((result) => result.status).sort()
    assert.deepEqual(statuses, [200, 409], JSON.stringify(results.map((r) => r.body)))
    const after = await getJson(http.baseUrl, `/gates?subject=${encodeURIComponent(subject)}`)
    assert.equal(after.body.gate.state, 'stable')
    assert.equal(after.body.gate.rev, 3)
    assert.equal(after.body.gate.history.filter((entry) => entry.to === 'stable').length, 1)

    // 回滚：stable → reviewed，不删记录。
    const rollback = await postJson(http.baseUrl, '/gates/rollback', {
      subject,
      actor: 'kanyifei',
      requestId: 'req-rollback-1',
      reason: '需要补跑回归',
    })
    assert.equal(rollback.status, 200)
    assert.equal(rollback.body.gate.state, 'reviewed')
    assert.equal(rollback.body.gate.invalidatedReason, 'manual-rollback')
    assert.equal(rollback.body.gate.history.at(-1).reason, '需要补跑回归')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

/** 等门禁记录落库：收尾记账是异步的（`void observeGate`），run 到终态不代表记录已写完。 */
async function waitGate(baseUrl, subject, predicate = () => true) {
  let latest = null
  const settled = await waitFor(
    async () => {
      const { body } = await getJson(baseUrl, `/gates?subject=${encodeURIComponent(subject)}`)
      latest = body
      return Boolean(body?.gate && body.gate.derived !== true && predicate(body.gate))
    },
    { timeoutMs: 10_000, intervalMs: 50 },
  )
  assert.ok(settled, `门禁记录未落库: ${JSON.stringify(latest)}`)
  return latest
}

/** 等运行详情里的字段出现（`run.gate` 在 observeGate 结束后才回填）。 */
async function waitRunField(baseUrl, id, predicate, description) {
  let latest = null
  const settled = await waitFor(
    async () => {
      const { body } = await getJson(baseUrl, `/run?id=${id}`)
      latest = body.run
      return predicate(latest)
    },
    { timeoutMs: 10_000, intervalMs: 50 },
  )
  assert.ok(settled, `${description}: ${JSON.stringify(latest)}`)
  return latest
}

test('门禁评估自动落库：收尾写 draft、/gates/evaluate 幂等、stable 不被覆盖', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-gate-evaluate-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir, {
    scriptHash: 'script-aaa',
    seedHash: 'seed-aaaa',
    // heal 统计只从结果行来：插件透传到 run，面板据此展示（缺省显示「无 heal 记录」）。
    heal: {
      applied: 2,
      skipped: 1,
      rejected: 1,
      patches: [{ path: 'scripts/app-curated.spec.ts', reason: '定位器重写' }],
    },
  })
  const traceFile = path.join(dir, 'playwright-trace.txt')
  writePlaywrightControl(tree.specDir, { traceFile })
  const { harness, http } = await startPlugin(
    appConfig({ dir, ...tree, fake, overrides: { curatedGateMinCases: 4 } }),
  )
  try {
    // 1) curated 4/4 → 收尾自动落库 draft（actor=system），不再只靠读时派生。
    const curated = await postJson(http.baseUrl, '/regressions/curated', {})
    assert.equal(curated.status, 202)
    const curatedRun = await waitRun(http.baseUrl, curated.body.run.id)
    assert.equal(curatedRun.status, 'succeeded')
    const curatedGate = await waitGate(http.baseUrl, curatedRun.subjectKey)
    assert.equal(curatedGate.gate.state, 'draft')
    assert.equal(curatedGate.gate.kind, 'curated')
    assert.equal(curatedGate.gate.rev, 1)
    assert.equal(curatedGate.gate.evidence.curated.runId, curatedRun.id)
    assert.equal(curatedGate.gate.history.at(-1).actor, 'system')
    assert.equal(curatedGate.gate.history.at(-1).reason, 'run-finished')

    // 2) 生成运行：heal 统计进 /run 与 /history，收尾同样自动写 draft。
    const started = await postJson(http.baseUrl, '/runs', {
      requirementId: '303',
      title: '需求 303',
      outline: 'outline-a.md',
      noRun: true,
    })
    assert.equal(started.status, 202)
    const run = await waitRun(http.baseUrl, started.body.run.id)
    assert.equal(run.heal.applied, 2)
    assert.equal(run.heal.skipped, 1)
    assert.equal(run.heal.rejected, 1)
    assert.equal(run.heal.patches[0].path, 'scripts/app-curated.spec.ts')
    assert.match(run.heal.patches[0].reason, /定位器/)
    const history = await getJson(http.baseUrl, '/history')
    const listedRun = history.body.runs.find((item) => item.id === run.id)
    assert.equal(listedRun.heal.applied, 2)
    // 生成运行的记录没有 quarantine：面板显示「无隔离」，不是空列表。
    const freshRun = await waitRunField(
      http.baseUrl,
      run.id,
      (value) => Array.isArray(value.gate?.quarantine),
      '运行详情未带出 gate.quarantine',
    )
    assert.deepEqual(freshRun.gate.quarantine, [])

    const subject = run.stateKey
    assert.ok(subject, '状态缺少 stateKey')

    const generatedGate = await waitGate(http.baseUrl, subject)
    assert.equal(generatedGate.gate.state, 'draft')
    assert.equal(generatedGate.gate.rev, 1)
    assert.equal(generatedGate.gate.evidence.generated.runId, run.id)

    // 3) 显式 /gates/evaluate 与自动落库同载荷 → 幂等重放，不涨 rev。
    const replay = await postJson(http.baseUrl, '/gates/evaluate', { subject, actor: 'pilot' })
    assert.equal(replay.status, 200, JSON.stringify(replay.body))
    assert.equal(replay.body.replayed, true)
    assert.equal(replay.body.skipped, false)
    assert.equal(replay.body.gate.rev, 1)

    // 4) 显式评估同样要留 actor。
    const noActor = await postJson(http.baseUrl, '/gates/evaluate', { subject })
    assert.equal(noActor.status, 400)
    assert.equal(noActor.body.code, 'gate-actor-required')

    // 5) 显式评估不能替代人工转场：draft 仍要走 review/promote。
    const reviewed = await postJson(http.baseUrl, '/gates/review', {
      subject,
      actor: 'kanyifei',
      requestId: 'req-review-eval',
    })
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body))
    const promoted = await postJson(http.baseUrl, '/gates/promote', {
      subject,
      actor: 'kanyifei',
      requestId: 'req-promote-eval',
    })
    assert.equal(promoted.status, 200, JSON.stringify(promoted.body))
    assert.equal(promoted.body.gate.state, 'stable')
    const stableRev = promoted.body.gate.rev

    // 6) 同 subject 的新运行（脚本未变）收尾不覆盖 stable：显式评估排队在同一写入链之后，
    //    到这里自动流程已经跑完，可以确定它走的是 skip 分支。
    const again = await postJson(http.baseUrl, '/runs', {
      requirementId: '303',
      title: '需求 303',
      outline: 'outline-a.md',
      noRun: true,
    })
    assert.equal(again.status, 202)
    const againRun = await waitRun(http.baseUrl, again.body.run.id)
    assert.equal(againRun.status, 'experimental')
    const skipped = await postJson(http.baseUrl, '/gates/evaluate', { subject, actor: 'pilot' })
    assert.equal(skipped.status, 200, JSON.stringify(skipped.body))
    assert.equal(skipped.body.skipped, true)
    assert.equal(skipped.body.reason, 'record-stable')
    assert.equal(skipped.body.gate.state, 'stable')
    assert.equal(skipped.body.gate.rev, stableRev)
    const finalGate = await getJson(http.baseUrl, `/gates?subject=${encodeURIComponent(subject)}`)
    assert.equal(finalGate.body.gate.state, 'stable')
    assert.equal(finalGate.body.gate.rev, stableRev)
    assert.equal(
      finalGate.body.gate.history.filter((entry) => entry.reason === 'run-finished').length,
      1,
    )

    // 7) curated 红灯 → 失败用例进 quarantine，运行详情带出隔离清单。
    writePlaywrightControl(tree.specDir, { traceFile, fail: true })
    const red = await postJson(http.baseUrl, '/regressions/curated', {})
    assert.equal(red.status, 202)
    const redRun = await waitRun(http.baseUrl, red.body.run.id)
    assert.equal(redRun.status, 'failed')
    const quarantined = await waitRunField(
      http.baseUrl,
      redRun.id,
      (value) => value.gate?.quarantine?.length >= 1,
      '运行详情未带出 quarantine',
    )
    // 两个 spec 里同名用例都失败：两条隔离记录，都指向本次运行。
    assert.equal(quarantined.gate.quarantine.length, 2)
    assert.match(quarantined.gate.quarantine[0].case, /run-001/)
    assert.equal(quarantined.gate.quarantine[0].runId, redRun.id)
    assert.equal(quarantined.gate.quarantine[0].greenStreak, 0)
    const redGate = await waitGate(
      http.baseUrl,
      curatedRun.subjectKey,
      (gate) => gate.quarantine.length >= 1,
    )
    assert.equal(redGate.gate.kind, 'curated')
    assert.equal(redGate.gate.state, 'draft')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('门禁证据持久化：curated run 被 maxRuns 裁剪后 review/promote 仍复用 curated 证据', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-gate-curated-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir, { scriptHash: 'script-aaa', seedHash: 'seed-aaaa' })
  writePlaywrightControl(tree.specDir, { traceFile: path.join(dir, 'playwright-trace.txt') })
  const { harness, http } = await startPlugin(
    // maxRuns=2：一次 curated + 两次生成运行之后，curated 必然被运行历史裁剪淘汰。
    appConfig({ dir, ...tree, fake, overrides: { curatedGateMinCases: 4, maxRuns: 2 } }),
  )
  try {
    const curated = await postJson(http.baseUrl, '/regressions/curated', {})
    assert.equal(curated.status, 202)
    const curatedRun = await waitRun(http.baseUrl, curated.body.run.id)
    assert.equal(curatedRun.status, 'succeeded')
    assert.equal(curatedRun.stats.expected, 4)
    await waitGate(http.baseUrl, curatedRun.subjectKey)

    let subject = ''
    for (const requirementId of ['401', '402']) {
      const started = await postJson(http.baseUrl, '/runs', {
        requirementId,
        title: `需求 ${requirementId}`,
        outline: 'outline-a.md',
        noRun: true,
      })
      assert.equal(started.status, 202)
      const run = await waitRun(http.baseUrl, started.body.run.id)
      subject = run.stateKey
      assert.ok(subject, '状态缺少 stateKey')
    }

    // 1) curated 运行已被裁剪出运行历史（内存与 store 都不留）。
    const history = await getJson(http.baseUrl, '/history')
    assert.ok(
      history.body.runs.every((item) => item.id !== curatedRun.id),
      JSON.stringify(history.body.runs.map((item) => item.id)),
    )

    // 2) 关键证据独立落库：id/subject/status/expected/unexpected/skipped/testVersion/finishedAt/脚本 hash。
    const stored = await waitFor(
      async () => harness.store.getState(ID, 'curatedEvidence')?.run?.id === curatedRun.id,
      { timeoutMs: 10_000, intervalMs: 50 },
    )
    assert.ok(stored, 'curated 证据快照未落库')
    const snapshot = harness.store.getState(ID, 'curatedEvidence').run
    assert.equal(snapshot.subjectKey, curatedRun.subjectKey)
    assert.equal(snapshot.status, 'succeeded')
    assert.equal(snapshot.stats.expected, 4)
    assert.equal(snapshot.stats.unexpected, 0)
    assert.equal(snapshot.stats.skipped, 0)
    assert.equal(snapshot.testVersion, curatedRun.testVersion)
    assert.equal(snapshot.finishedAt, curatedRun.finishedAt)
    assert.equal(snapshot.scriptHash, curatedRun.scriptHash)
    assert.equal(snapshot.caseResults.length, 4)

    // 3) 裁剪后 review：curated 证据从快照恢复，artifact 仍钉住 curatedRunId。
    const reviewed = await postJson(http.baseUrl, '/gates/review', {
      subject,
      actor: 'kanyifei',
      requestId: 'req-curated-review-1',
    })
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body))
    assert.equal(reviewed.body.gate.artifact.curatedRunId, curatedRun.id)

    // 4) 重启插件（内存 run 重建，store 里的 runs 也没有 curated）：晋升仍要恢复 curated 证据。
    await harness.supervisor.stopPlugin(ID)
    await harness.supervisor.startPlugin(ID)

    const promoted = await postJson(http.baseUrl, '/gates/promote', {
      subject,
      actor: 'kanyifei',
      requestId: 'req-curated-promote-1',
    })
    assert.equal(promoted.status, 200, JSON.stringify(promoted.body))
    assert.equal(promoted.body.gate.state, 'stable')
    assert.equal(promoted.body.gate.artifact.curatedRunId, curatedRun.id)
    assert.equal(promoted.body.gate.evidence.curated.runId, curatedRun.id)
    assert.equal(promoted.body.gate.evidence.curated.expected, 4)

    // 5) curated 主体同样可审：runId 指向已被裁剪掉的那次 curated 运行。
    const curatedReviewed = await postJson(http.baseUrl, '/gates/review', {
      subject: curatedRun.subjectKey,
      runId: curatedRun.id,
      actor: 'kanyifei',
      requestId: 'req-curated-subject-1',
    })
    assert.equal(curatedReviewed.status, 200, JSON.stringify(curatedReviewed.body))
    assert.equal(curatedReviewed.body.gate.state, 'reviewed')
    assert.equal(curatedReviewed.body.gate.evidence.curated.runId, curatedRun.id)
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('run report 读取：接受 core 当前 version 2，中文失败标题与长文本不被截断/替换', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sc-copilot-report-'))
  try {
    const longTitle = `CASE-004 结果码选择：候选、标签折叠、全选/清空只改草稿 ${'中文长文本说明·'.repeat(30)}`
    const reportPath = path.join(dir, 'key.run-report.json')
    await fs.promises.writeFile(
      reportPath,
      JSON.stringify({
        version: 2,
        failures: [{ testTitle: longTitle, category: 'UNKNOWN', owner: 'unknown' }],
        coverage: { ratio: 0.8, basis: 'executed' },
      }),
      'utf8',
    )
    const report = readRunReport(reportPath, { allowRoots: [dir] })
    assert.ok(report, 'version 2 的 run report 必须被读取')
    assert.equal(report.failures[0].testTitle, longTitle)
    assert.equal(report.failures[0].testTitle.includes('\uFFFD'), false)

    const v3Path = path.join(dir, 'v3.run-report.json')
    await fs.promises.writeFile(v3Path, JSON.stringify({ version: 3, failures: [] }), 'utf8')
    assert.equal(readRunReport(v3Path, { allowRoots: [dir] }), null)

    const evidence = evidenceFromRun(
      {
        id: 'sc-report-1',
        kind: 'generated',
        status: 'failed',
        stateKey: 'requirement:10004::run-004-示例日志.md',
        quality: { gate: 'passed', experimental: true, reasons: [] },
        failures: [],
      },
      { report },
    )
    assert.equal(evidence.failures[0].testTitle, longTitle)
    assert.equal(evidence.failures[0].category, 'UNKNOWN')
    assert.equal(evidence.failuresHash.length, 16)

    // 门禁原因里引用的失败标题（titleOf 截取前 3 个）同样不能出现替换字符。
    const evaluation = evaluateGate({
      target: 'reviewed',
      kind: 'generated',
      evidence: { ...evidence, quality: { gate: 'failed', experimental: false, reasons: [] } },
      policy: DEFAULT_GATE_POLICY,
      now: NOW_MS,
    })
    const text = JSON.stringify(evaluation.reasons)
    assert.equal(text.includes('\uFFFD'), false)
    assert.ok(text.includes('全选/清空只改草稿'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
