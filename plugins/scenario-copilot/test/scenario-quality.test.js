import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createHarness,
  startHttpServer,
  waitFor,
} from '@trellis-board/test-support/plugin-runtime.js'
import {
  buildQuality,
  deriveRunStatus,
  groupStatus,
  normalizeQualityBlock,
  parseCoverageLogs,
  parseFailureReason,
  parseSelectorWarnings,
  readCoverageState,
  reconcileHollowCaseResults,
  resolveCoverage,
} from '../server/services/run-quality.js'
import { appConfig, writeAppTree, writeFakeScenario } from './fixtures/app-fixtures.js'

const ID = 'scenario-copilot'
const MODULE = fileURLToPath(new URL('../index.js', import.meta.url))

// 现场运行 sc-1000000000001-aaaa（requirement:10001，run-002 示例策略）的日志摘录。
// 运行日志只存在内存里，这里按 CLI 的打印格式（pipeline-runner.ts / pipeline-summary.ts /
// generator.ts）复现关键片段；数值取自该 run 的状态文件 key-c55e1f5990abdc3d.json。
const PVPA_LOGS = `$ node scenario-copilot.js pipeline --outline run-002-示例策略.md --stop-after generate
🔍 [Pipeline Step 3/5] Verifying Outline Alignment & Coverage Ratio...
  Coverage Ratio: 57.2% | Matched: 44/97
[ScenarioGenerator] Selector contract warnings:
line 968 [exact-name-on-weint-operation] page.getByText('删除') 缺少 role/scope 限定，可能命中多个操作按钮
line 1002 [exact-name-on-weint-operation] page.getByText('编辑') 缺少 role/scope 限定，可能命中多个操作按钮
⏸️ [Pipeline] Stopped after "generate" stage. Resume with --resume.

=================== Scenario Pipeline Summary ===================
Scenario: run-002 示例策略 E2E 测试大纲
Alignment Coverage Ratio: 57.2% [FAILED]
Matched Steps: 44 | Partial: 23 | Missing: 30
Script quality: 30 step(s) left as NEED_SNAPSHOT placeholders, 305 assertion(s) in total.
[scenario-copilot] result: {"success":false,"resumed":false,"stoppedAfter":"generate","failedTests":[],"caseResults":[],"statePath":"/runs/key-c55e1f5990abdc3d.json","snapshotPath":null,"scriptPath":null,"coveragePassed":false,"placeholderSteps":30,"assertionCount":305,"hollowCases":[]}
`

// 状态文件 coverage 段（key-c55e1f5990abdc3d.json）。
const PVPA_COVERAGE = {
  ratio: 0.5721649484536082,
  passed: false,
  matched: 44,
  partial: 23,
  missing: 30,
  placeholder: 30,
  assertions: 305,
}

// 现场运行 sc-1000000000002-bbbb（requirement:10002）：覆盖率 95.7% 通过、占位步骤 1 个，
// 旧实现按退出码 0 记成 succeeded。coverage 段来自 key-c2fecb6b868a9784.json。
const E1WP_COVERAGE = {
  ratio: 0.9568965517241379,
  passed: true,
  matched: 54,
  partial: 3,
  missing: 1,
  placeholder: 1,
  assertions: 172,
}

function persistedRun(overrides = {}) {
  return {
    id: 'sc-1',
    groupId: '',
    regressionName: '',
    status: 'paused',
    subject: { kind: 'requirement', key: 'requirement:10001', title: 'run-002 示例策略' },
    subjectKey: 'requirement:10001',
    requirementId: '10001',
    requirementCode: 'R10001',
    taskKey: '',
    taskTitle: 'run-002 示例策略',
    outline: 'run-002-示例策略.md',
    testVersion: 'R10001-20260101-090000-v1',
    stateKey: 'requirement:10001::run-002-示例策略.md',
    stage: 'generate',
    paused: true,
    coveragePassed: false,
    placeholderSteps: 0,
    assertionCount: 0,
    hollowCases: [],
    nextStage: 'verify',
    resumed: false,
    failedTests: [],
    caseResults: [],
    statePath: '',
    targetUrl: 'https://example.test/',
    noRun: false,
    input: null,
    startedAt: '2026-01-01T07:22:49.000Z',
    finishedAt: '2026-01-01T07:32:23.000Z',
    durationMs: 574000,
    exitCode: 1,
    scriptPath: '',
    error: null,
    ...overrides,
  }
}

test('覆盖率解析：状态文件 > 日志 > 结果行，解析不到不默认通过', async () => {
  const fromLogs = parseCoverageLogs(PVPA_LOGS)
  assert.equal(fromLogs.source, 'log')
  assert.ok(Math.abs(fromLogs.ratio - 0.5722) < 0.001)
  assert.equal(fromLogs.passed, false)
  assert.equal(fromLogs.matched, 44)
  assert.equal(fromLogs.partial, 23)
  assert.equal(fromLogs.missing, 30)
  assert.equal(fromLogs.placeholder, 30)
  assert.equal(fromLogs.assertions, 305)

  // 日志与结果行都没有覆盖率：必须显式不可用，不能退化成"通过"。
  const unknown = resolveCoverage({ logs: '启动失败: spawn ENOENT', result: null })
  assert.equal(unknown.available, false)
  assert.equal(unknown.passed, null)
  assert.equal(unknown.source, 'none')

  // 结果行只有布尔值时仍可用，但没有数值。
  const fromResult = resolveCoverage({ result: { coveragePassed: false } })
  assert.equal(fromResult.available, true)
  assert.equal(fromResult.passed, false)
  assert.equal(fromResult.ratio, null)
  assert.equal(fromResult.source, 'result')

  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-coverage-'))
  try {
    const runsDir = path.join(dir, 'runs')
    await mkdir(runsDir, { recursive: true })
    const statePath = path.join(runsDir, 'key-c55e1f5990abdc3d.json')
    await writeFile(
      statePath,
      JSON.stringify({ version: 1, stage: 'generated', coverage: PVPA_COVERAGE }),
      'utf8',
    )
    // 状态文件优先于日志：两者都指向同一 run 时取更权威的数值。
    const resolved = resolveCoverage({ statePath, logs: PVPA_LOGS, allowRoots: [dir] })
    assert.equal(resolved.source, 'state')
    assert.ok(Math.abs(resolved.ratio - PVPA_COVERAGE.ratio) < 1e-9)
    assert.equal(resolved.matched, 44)

    // allowRoots 之外的状态文件不读，退回日志。
    assert.equal(readCoverageState(statePath, { allowRoots: [path.join(dir, 'other')] }), null)
    const fallback = resolveCoverage({
      statePath,
      logs: PVPA_LOGS,
      allowRoots: [path.join(dir, 'other')],
    })
    assert.equal(fallback.source, 'log')

    // 损坏的状态文件同样降级。
    await writeFile(statePath, '{not json', 'utf8')
    assert.equal(readCoverageState(statePath, { allowRoots: [dir] }), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('选择器告警逐行解析并去重', () => {
  const warnings = parseSelectorWarnings(PVPA_LOGS)
  assert.equal(warnings.length, 2)
  assert.deepEqual(warnings[0], {
    line: 968,
    rule: 'exact-name-on-weint-operation',
    message: "page.getByText('删除') 缺少 role/scope 限定，可能命中多个操作按钮",
  })
  assert.equal(warnings[1].line, 1002)

  // 同一份日志重复打印（重试）时不重复计数。
  const duplicated = parseSelectorWarnings(`${PVPA_LOGS}\n${PVPA_LOGS}`)
  assert.equal(duplicated.length, 2)
  assert.deepEqual(parseSelectorWarnings('没有任何告警'), [])
})

test('质量门槛：覆盖率不达标/未知一律实验态，Generate 恒为实验态', () => {
  const below = buildQuality({
    kind: 'generated',
    coverage: { available: true, ratio: 0.5722, passed: false, source: 'state' },
    placeholderSteps: 30,
    assertionCount: 305,
  })
  assert.equal(below.gate, 'experimental')
  assert.equal(below.experimental, true)
  const coverageReason = below.reasons.find((reason) => reason.code === 'coverage-below-threshold')
  assert.ok(coverageReason, '缺少覆盖率原因')
  assert.match(coverageReason.message, /57\.2%/)
  assert.equal(coverageReason.severity, 'block')
  assert.equal(deriveRunStatus({ kind: 'generated', exitCode: 1, quality: below }), 'experimental')

  // Q1：覆盖率达标也不显示成功，Generate 恒为实验态。
  const passing = buildQuality({
    kind: 'generated',
    coverage: { available: true, ratio: 0.9569, passed: true, source: 'state' },
  })
  assert.equal(passing.gate, 'passed')
  assert.equal(passing.experimental, true)
  assert.equal(
    deriveRunStatus({ kind: 'generated', exitCode: 0, quality: passing }),
    'experimental',
  )

  // 没有覆盖率结论：gate unknown，不得出现 succeeded。
  const unknown = buildQuality({ kind: 'generated', coverage: null })
  assert.equal(unknown.gate, 'unknown')
  assert.ok(unknown.reasons.some((reason) => reason.code === 'coverage-unknown'))
  const unknownStatus = deriveRunStatus({ kind: 'generated', exitCode: 0, quality: unknown })
  assert.notEqual(unknownStatus, 'succeeded')

  // 执行失败仍是失败。
  const executionFailed = buildQuality({
    kind: 'generated',
    coverage: { available: true, ratio: 0.96, passed: true, source: 'state' },
    failedTests: ['用例 2：删除策略'],
  })
  assert.equal(executionFailed.executionFailed, true)
  assert.equal(
    deriveRunStatus({ kind: 'generated', exitCode: 1, quality: executionFailed }),
    'failed',
  )

  // 进程没有正常退出（被信号终止 / 启动失败）不能被包装成实验态。
  assert.equal(deriveRunStatus({ kind: 'generated', exitCode: null, quality: passing }), 'failed')
})

test('空壳用例是硬门槛：按失败计不得算 passed，占位步骤与选择器告警只作原因', () => {
  const hollowCases = [{ caseId: 'CASE-3', title: '删除策略', steps: 4 }]
  // 空壳用例被 core 报成 passed，插件必须降级为 failed 并留下可审计标记。
  const reconciled = reconcileHollowCaseResults(
    [
      { title: 'demo.spec.ts › CASE-1 列表', status: 'passed' },
      { title: 'demo.spec.ts › CASE-3 删除策略', status: 'passed' },
      { title: 'demo.spec.ts › CASE-4 失败用例', status: 'failed' },
    ],
    hollowCases,
  )
  assert.equal(reconciled[0].status, 'passed')
  assert.equal(reconciled[1].status, 'failed')
  assert.equal(reconciled[1].hollow, true)
  assert.equal(reconciled[1].statusReason, 'hollow-case')
  assert.equal(reconciled[2].status, 'failed')
  // CASE-3 与 CASE-30 不能互相误伤。
  assert.equal(
    reconcileHollowCaseResults([{ title: 'CASE-30 其他', status: 'passed' }], hollowCases)[0]
      .status,
    'passed',
  )

  const hollow = buildQuality({
    kind: 'generated',
    coverage: { available: true, ratio: 0.96, passed: true, source: 'state' },
    hollowCases,
  })
  // 空壳用例是确定性失败，不是“实验态”：gate=failed、不带实验徽标。
  assert.equal(hollow.gate, 'failed')
  assert.equal(hollow.experimental, false)
  assert.equal(hollow.executionFailed, true)
  assert.equal(deriveRunStatus({ kind: 'generated', exitCode: 0, quality: hollow }), 'failed')
  const hollowReason = hollow.reasons.find((reason) => reason.code === 'hollow-cases')
  assert.equal(hollowReason.severity, 'block')
  assert.match(hollowReason.message, /空壳用例 1 个/)
  assert.match(hollowReason.message, /CASE-3/)

  const warningsOnly = buildQuality({
    kind: 'generated',
    coverage: { available: true, ratio: 0.96, passed: true, source: 'state' },
    placeholderSteps: 1,
    assertionCount: 172,
    selectorWarnings: parseSelectorWarnings(PVPA_LOGS),
  })
  assert.equal(warningsOnly.gate, 'passed')
  assert.deepEqual(
    warningsOnly.reasons.map((reason) => [reason.code, reason.severity]),
    [
      ['placeholder-steps', 'warn'],
      ['selector-warnings', 'warn'],
    ],
  )
})

test('spec 静态校验命中作为 warn 进入 quality.reasons，不改变 gate 结论', () => {
  const report = buildQuality({
    kind: 'generated',
    coverage: { available: true, ratio: 1, passed: true, source: 'state' },
    specAudit: [
      { file: 'CASE-001.spec.ts', rule: 'filter-scope', line: 12 },
      { file: 'CASE-002.spec.ts', rule: 'row-text-snapshot', line: 4 },
    ],
  })
  const auditReason = report.reasons.find((item) => item.code === 'spec-audit')
  assert.ok(auditReason, '命中静态校验时应产出 spec-audit reason')
  assert.equal(auditReason.severity, 'warn')
  assert.match(auditReason.message, /2 条静态校验命中/)
  assert.match(auditReason.message, /filter-scope@CASE-001\.spec\.ts:12/)
  // 静态校验只是告警，不单独阻断门禁。
  assert.equal(report.gate, 'passed')
})

test('无 spec 静态校验命中时不产生 spec-audit reason', () => {
  const report = buildQuality({
    kind: 'generated',
    coverage: { available: true, ratio: 1, passed: true, source: 'state' },
    specAudit: [],
  })
  assert.ok(!report.reasons.some((item) => item.code === 'spec-audit'))
})

test('结构化质量阻断：qualityBlock 抬成 block 原因，状态判 failed 而非实验态', () => {
  const block = {
    code: 'SYNTAX_ERROR',
    message: '脚本语法校验失败',
    reasons: ['line 12: Unexpected token'],
  }
  assert.deepEqual(normalizeQualityBlock(block), block)
  // 无阻断 / 形状不对：当没有，不猜。
  assert.equal(normalizeQualityBlock(null), null)
  assert.equal(normalizeQualityBlock(undefined), null)
  assert.equal(normalizeQualityBlock('SYNTAX_ERROR'), null)
  assert.equal(normalizeQualityBlock({}), null)

  const blocked = buildQuality({
    kind: 'generated',
    coverage: { available: true, ratio: 0.96, passed: true, source: 'state' },
    qualityBlock: block,
  })
  assert.equal(blocked.executionFailed, false)
  assert.equal(blocked.gate, 'failed')
  assert.equal(blocked.experimental, false)
  assert.deepEqual(blocked.qualityBlock, block)
  const reason = blocked.reasons[0]
  assert.equal(reason.code, 'syntax-error')
  assert.equal(reason.severity, 'block')
  assert.match(reason.message, /脚本语法校验失败/)
  assert.match(reason.message, /line 12: Unexpected token/)
  // exitCode=1 但无失败用例时，旧逻辑会判成 experimental。
  assert.equal(deriveRunStatus({ kind: 'generated', exitCode: 1, quality: blocked }), 'failed')

  // 普通运行没有 qualityBlock：门槛与状态语义不变。
  const plain = buildQuality({
    kind: 'generated',
    coverage: { available: true, ratio: 0.96, passed: true, source: 'state' },
  })
  assert.equal(plain.qualityBlock, null)
  assert.equal(plain.gate, 'passed')
  assert.equal(plain.experimental, true)
  assert.equal(deriveRunStatus({ kind: 'generated', exitCode: 1, quality: plain }), 'experimental')
})

test('paused 保留状态并带实验徽标', () => {
  const quality = buildQuality({
    kind: 'generated',
    coverage: { available: true, ratio: 0.5722, passed: false, source: 'state' },
    placeholderSteps: 30,
    paused: true,
  })
  assert.equal(quality.experimental, true)
  assert.equal(deriveRunStatus({ kind: 'generated', exitCode: 1, paused: true, quality }), 'paused')
  // 取消优先于 paused：取消的运行不留在"已暂停"。
  assert.equal(
    deriveRunStatus({ kind: 'generated', exitCode: null, paused: true, cancelled: true, quality }),
    'cancelled',
  )
})

test('组终态：paused / 实验态子运行不再算成功', () => {
  assert.equal(groupStatus([{ status: 'succeeded' }]), 'succeeded')
  assert.equal(groupStatus([{ status: 'paused' }]), 'experimental')
  assert.equal(groupStatus([{ status: 'experimental' }]), 'experimental')
  assert.equal(groupStatus([{ status: 'succeeded' }, { status: 'experimental' }]), 'experimental')
  assert.equal(groupStatus([{ status: 'succeeded' }, { status: 'failed' }]), 'partial')
  assert.equal(groupStatus([{ status: 'failed' }]), 'failed')
  assert.equal(groupStatus([{ status: 'cancelled' }]), 'cancelled')
  assert.equal(groupStatus([{ status: 'running' }]), 'running')
})

test('失败原因：从日志尾部提取快照过稀疏的硬失败行，取最近一条', () => {
  const sparse = [
    '$ node scenario-copilot.js pipeline --outline run-002-示例策略.md',
    '🔎 [Pipeline Step 1.5/5] No page snapshot yet — capturing one before generation...',
    'SnapshotSparseError: Snapshot too sparse (12 < 20); page may not have rendered',
    '    at assertSnapshotDensity (file:///runs/page-recon.js:100:9)',
  ].join('\n')
  assert.equal(
    parseFailureReason(sparse),
    'Snapshot too sparse (12 < 20); page may not have rendered',
  )

  // 没有类名前缀、带 chalk 颜色时同样命中。
  assert.equal(
    parseFailureReason(
      '\u001b[31mSnapshot too sparse (0 < 20); page may not have rendered\u001b[39m',
    ),
    'Snapshot too sparse (0 < 20); page may not have rendered',
  )

  // 重跑过一整轮（日志里有两段硬失败）时取收尾阶段那一条，早期尝试不能顶替真实原因。
  assert.equal(
    parseFailureReason(
      [
        'SnapshotSparseError: Snapshot too sparse (3 < 20); page may not have rendered',
        'SnapshotSparseError: Snapshot too sparse (9 < 20); page may not have rendered',
      ].join('\n'),
    ),
    'Snapshot too sparse (9 < 20); page may not have rendered',
  )

  // 快照重抓的告警（page-recon 的小写 warning）不是硬失败，不能当原因。
  assert.equal(
    parseFailureReason('snapshot sparse: 3 elements (< 20); retrying once after 3000ms'),
    '',
  )

  // 无关日志不编造原因。
  assert.equal(parseFailureReason('Coverage Ratio: 96.0% | Matched: 48/50'), '')
  assert.equal(parseFailureReason(''), '')
})

test('现场反例 run：57.2% 与占位步骤 1 的运行都不再显示成功', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-history-'))
  const runsDir = path.join(dir, 'runs')
  await mkdir(runsDir, { recursive: true })
  const pvpaState = path.join(runsDir, 'key-c55e1f5990abdc3d.json')
  const e1wpState = path.join(runsDir, 'key-c2fecb6b868a9784.json')
  await writeFile(pvpaState, JSON.stringify({ version: 1, coverage: PVPA_COVERAGE }), 'utf8')
  await writeFile(e1wpState, JSON.stringify({ version: 1, coverage: E1WP_COVERAGE }), 'utf8')

  const harness = await createHarness({
    plugins: [
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: {
          workspaceDir: dir,
          outlinesDir: path.join(dir, 'outlines'),
          outputRoot: path.join(dir, 'output'),
        },
      },
    ],
    hostVersion: '0.2.0',
    start: false,
  })
  harness.store.setState(ID, 'runs', [
    persistedRun({
      id: 'sc-1000000000001-aaaa',
      statePath: pvpaState,
      outline: 'run-002-示例策略.md',
      coveragePassed: false,
      placeholderSteps: 30,
      assertionCount: 305,
    }),
    persistedRun({
      id: 'sc-1000000000002-bbbb',
      subjectKey: 'requirement:10002',
      requirementId: '10002',
      requirementCode: 'R10002',
      outline: 'run-001-示例列表.md',
      statePath: e1wpState,
      status: 'succeeded',
      exitCode: 0,
      coveragePassed: true,
      placeholderSteps: 1,
      assertionCount: 172,
    }),
    // run-009 旧记录：CASE-009 是无代码的空壳用例，core 结果报 passed，历史读回时也要降级。
    persistedRun({
      id: 'sc-1000000000003-cccc',
      subjectKey: 'requirement:10003',
      requirementId: '10003',
      requirementCode: 'R10003',
      outline: 'run-009-示例目录.md',
      status: 'failed',
      paused: false,
      coveragePassed: false,
      hollowCases: [{ caseId: 'CASE-009', title: 'CASE-009 列表联动与状态保留', steps: 7 }],
      caseResults: [
        { title: '10003-v30.spec.ts › CASE-001 列表筛选', status: 'passed' },
        { title: '10003-v30.spec.ts › CASE-009 列表联动与状态保留', status: 'passed' },
      ],
    }),
    // 旧版 summaryOf 把缺失的覆盖率默认成 true；没有 statePath 的运行不能据此判定通过。
    persistedRun({
      id: 'sc-1000000000004-dddd',
      subjectKey: 'requirement:10002',
      requirementId: '10002',
      requirementCode: 'R10002',
      outline: 'run-001-示例列表.md',
      status: 'failed',
      paused: false,
      stage: 'generate',
      nextStage: '',
      statePath: '',
      exitCode: null,
      coveragePassed: true,
      error: 'scenario-copilot 退出码 SIGTERM',
    }),
  ])
  await harness.runtime.start()
  const http = await startHttpServer(harness.runtime)
  try {
    const response = await fetch(`${http.baseUrl}/api/plugins/${ID}/history`)
    assert.equal(response.status, 200)
    const { runs } = await response.json()
    const pvpa = runs.find((run) => run.id === 'sc-1000000000001-aaaa')
    const e1wp = runs.find((run) => run.id === 'sc-1000000000002-bbbb')

    assert.ok(pvpa && e1wp, '历史运行没有被恢复')
    assert.equal(pvpa.status, 'paused')
    assert.equal(pvpa.quality.experimental, true)
    assert.equal(pvpa.quality.gate, 'experimental')
    assert.ok(pvpa.quality.reasons.some((reason) => reason.code === 'coverage-below-threshold'))
    assert.equal(pvpa.coverage.source, 'state')
    assert.ok(Math.abs(pvpa.coverage.ratio - 0.5722) < 0.001)
    assert.equal(pvpa.coverage.matched, 44)
    assert.equal(pvpa.coveragePassed, false)

    assert.equal(e1wp.status, 'paused')
    assert.notEqual(e1wp.status, 'succeeded')
    assert.equal(e1wp.quality.experimental, true)
    assert.equal(e1wp.quality.gate, 'passed')
    assert.equal(e1wp.quality.placeholderSteps, 1)
    assert.ok(e1wp.quality.reasons.some((reason) => reason.code === 'placeholder-steps'))
    assert.equal(e1wp.coveragePassed, true)

    const legacyHollow = runs.find((run) => run.id === 'sc-1000000000003-cccc')
    assert.equal(legacyHollow.caseResults[0].status, 'passed')
    assert.equal(legacyHollow.caseResults[1].status, 'failed')
    assert.equal(legacyHollow.caseResults[1].hollow, true)
    assert.equal(
      legacyHollow.caseResults.filter((item) => item.status === 'passed').length,
      1,
      '历史记录里的空壳用例不能继续算 passed',
    )

    const interrupted = runs.find((run) => run.id === 'sc-1000000000004-dddd')
    assert.equal(interrupted.status, 'failed')
    assert.equal(interrupted.coverage.available, false)
    assert.equal(interrupted.quality.gate, 'unknown')
    assert.notEqual(interrupted.quality.gate, 'passed')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

// 假 CLI 只吐退出码 1 时面板看不出原因；P0-2 的快照过稀疏硬失败必须把日志行抬进 run.error。
test('硬失败：快照过稀疏的日志原因写进 run.error，退出码语义不变', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-sparse-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir, {
    exitCode: 1,
    failOutput: [
      'SnapshotSparseError: Snapshot too sparse (12 < 20); page may not have rendered',
      '    at assertSnapshotDensity (file:///runs/page-recon.js:100:9)',
    ],
  })
  const harness = await createHarness({
    plugins: [
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: appConfig({ dir, fake, ...tree }),
      },
    ],
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  try {
    const state = harness.supervisor.plugins.get(ID)
    assert.equal(state.status, 'running', `${ID} 未运行: ${state.lastError}`)

    const created = await fetch(`${http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requirementId: '101',
        title: '需求 101',
        outline: 'outline-a.md',
        targetUrl: 'https://app.example.test/#/',
        noRun: true,
      }),
    })
    assert.equal(created.status, 202)
    const { run } = await created.json()

    let latest = null
    const settled = await waitFor(
      async () => {
        const { run: current } = await fetch(
          `${http.baseUrl}/api/plugins/${ID}/run?id=${run.id}`,
        ).then((response) => response.json())
        latest = current
        return ['experimental', 'failed', 'passed'].includes(current?.status)
      },
      { timeoutMs: 20_000, intervalMs: 50 },
    )
    assert.ok(settled, `运行 ${run.id} 未到终态: ${JSON.stringify(latest)}`)

    assert.equal(latest.exitCode, 1)
    assert.notEqual(latest.status, 'passed')
    assert.equal(
      latest.error,
      'scenario-copilot 退出码 1：Snapshot too sparse (12 < 20); page may not have rendered',
    )
    // 原因行同时保留在日志里，面板展开日志仍能看到原始输出。
    assert.match(latest.logs, /SnapshotSparseError: Snapshot too sparse \(12 < 20\)/)
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

// 坏脚本语法门：exitCode=1 且没有失败用例，但 core 把结构化 qualityBlock 写进结果行和
// run report，插件必须抬成 block 原因并判 failed，不能落成"实验态"。
test('语法门 run：qualityBlock 写入 quality/reasons 且状态为 failed', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-syntax-block-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir, {
    exitCode: 1,
    qualityBlock: {
      code: 'SYNTAX_ERROR',
      message: '生成脚本语法校验失败',
      reasons: ['line 12: Unexpected token }'],
    },
  })
  const harness = await createHarness({
    plugins: [
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: appConfig({ dir, fake, ...tree }),
      },
    ],
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  try {
    const state = harness.supervisor.plugins.get(ID)
    assert.equal(state.status, 'running', `${ID} 未运行: ${state.lastError}`)

    const created = await fetch(`${http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requirementId: '101',
        title: '需求 101',
        outline: 'outline-a.md',
        targetUrl: 'https://app.example.test/#/',
        noRun: true,
      }),
    })
    assert.equal(created.status, 202)
    const { run } = await created.json()

    let latest = null
    const settled = await waitFor(
      async () => {
        const { run: current } = await fetch(
          `${http.baseUrl}/api/plugins/${ID}/run?id=${run.id}`,
        ).then((response) => response.json())
        latest = current
        return ['experimental', 'failed', 'succeeded'].includes(current?.status)
      },
      { timeoutMs: 20_000, intervalMs: 50 },
    )
    assert.ok(settled, `运行 ${run.id} 未到终态: ${JSON.stringify(latest)}`)

    // 没有失败用例，退出码只是 1：状态必须靠 qualityBlock 判死。
    assert.equal(latest.quality.executionFailed, false)
    assert.equal(latest.status, 'failed')
    assert.equal(latest.quality.gate, 'failed')
    assert.equal(latest.quality.experimental, false)
    assert.equal(latest.qualityBlock.code, 'SYNTAX_ERROR')
    const reason = latest.quality.reasons.find((item) => item.code === 'syntax-error')
    assert.ok(reason, `缺少语法门原因: ${JSON.stringify(latest.quality.reasons)}`)
    assert.equal(reason.severity, 'block')
    assert.match(reason.message, /生成脚本语法校验失败/)
    assert.match(reason.message, /line 12: Unexpected token \}/)
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

// 普通 run 没有 qualityBlock：结果行与 run report 两边都为 null，质量结论与实验态语义不变。
test('普通 run：没有 qualityBlock 时质量结论不受影响', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-no-block-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir)
  const harness = await createHarness({
    plugins: [
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: appConfig({ dir, fake, ...tree }),
      },
    ],
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  try {
    const state = harness.supervisor.plugins.get(ID)
    assert.equal(state.status, 'running', `${ID} 未运行: ${state.lastError}`)

    const created = await fetch(`${http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requirementId: '101',
        title: '需求 101',
        outline: 'outline-a.md',
        targetUrl: 'https://app.example.test/#/',
        noRun: true,
      }),
    })
    assert.equal(created.status, 202)
    const { run } = await created.json()

    let latest = null
    const settled = await waitFor(
      async () => {
        const { run: current } = await fetch(
          `${http.baseUrl}/api/plugins/${ID}/run?id=${run.id}`,
        ).then((response) => response.json())
        latest = current
        return ['experimental', 'failed', 'succeeded'].includes(current?.status)
      },
      { timeoutMs: 20_000, intervalMs: 50 },
    )
    assert.ok(settled, `运行 ${run.id} 未到终态: ${JSON.stringify(latest)}`)

    assert.equal(latest.qualityBlock, null)
    assert.equal(latest.quality.qualityBlock, null)
    assert.equal(latest.quality.gate, 'passed')
    assert.equal(latest.quality.experimental, true)
    assert.equal(latest.status, 'experimental')
    assert.ok(!latest.quality.reasons.some((item) => item.severity === 'block'))
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

// run-009 CASE-009 现场反例：空壳用例没有可执行代码却被 Playwright 报 passed。
// 插件收尾时必须把它改判 failed，且整轮不能以 passed/experimental 混过去。
test('空壳用例 run：core 报 passed 的空壳 CASE 被降级为 failed，运行判 failed', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-hollow-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir, {
    coverage: 'pass',
    coverageRatio: 0.96,
    exitCode: 0,
    hollowCases: [
      { caseId: 'CASE-009', title: 'CASE-009 列表联动与状态保留', steps: 7 },
    ],
    caseResults: [
      { title: '10003-v30.spec.ts › CASE-001 列表筛选', status: 'passed' },
      { title: '10003-v30.spec.ts › CASE-009 列表联动与状态保留', status: 'passed' },
    ],
  })
  const harness = await createHarness({
    plugins: [
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: appConfig({ dir, fake, ...tree }),
      },
    ],
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  try {
    const state = harness.supervisor.plugins.get(ID)
    assert.equal(state.status, 'running', `${ID} 未运行: ${state.lastError}`)

    const created = await fetch(`${http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requirementId: '101',
        title: '需求 101',
        outline: 'outline-a.md',
        targetUrl: 'https://app.example.test/#/',
        noRun: true,
      }),
    })
    assert.equal(created.status, 202)
    const { run } = await created.json()

    let latest = null
    const settled = await waitFor(
      async () => {
        const { run: current } = await fetch(
          `${http.baseUrl}/api/plugins/${ID}/run?id=${run.id}`,
        ).then((response) => response.json())
        latest = current
        return ['experimental', 'failed', 'succeeded'].includes(current?.status)
      },
      { timeoutMs: 20_000, intervalMs: 50 },
    )
    assert.ok(settled, `运行 ${run.id} 未到终态: ${JSON.stringify(latest)}`)

    assert.equal(latest.status, 'failed')
    assert.equal(latest.quality.gate, 'failed')
    assert.equal(latest.quality.experimental, false)
    assert.equal(latest.quality.executionFailed, true)
    const hollowReason = latest.quality.reasons.find((item) => item.code === 'hollow-cases')
    assert.ok(hollowReason)
    assert.equal(hollowReason.severity, 'block')
    assert.match(hollowReason.message, /CASE-009/)

    // 空壳 CASE 不再是 passed：面板按 caseResults 统计通过数时不会把它算进去。
    const cases = latest.caseResults
    assert.equal(cases.find((item) => /CASE-001/.test(item.title)).status, 'passed')
    const hollowCase = cases.find((item) => /CASE-009/.test(item.title))
    assert.equal(hollowCase.status, 'failed')
    assert.equal(hollowCase.hollow, true)
    assert.equal(cases.filter((item) => item.status === 'passed').length, 1)
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})
