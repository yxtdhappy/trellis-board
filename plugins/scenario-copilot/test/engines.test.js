import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildOutlineArgs,
  buildOutlineEnv,
  buildPipelineArgs,
  buildPipelineEnv,
  canonicalEnv,
  findCliRoot,
} from '../server/services/engines/legacy-cli.js'
import {
  DEFAULT_AGENT,
  buildBatchGeneratorPrompt,
  buildGeneratorPrompt,
  buildHealerPrompt,
  buildPlannerPrompt,
  buildPlaywrightMcpServer,
  checkPrdCoverage,
  createAgentMcpEngine,
  ensureActionTimeoutConfig,
  extractPrdCriteria,
  groupCasesByAc,
  outlineExplorationNotes,
  outlineSeedNotes,
  parseBatchGeneratorOutcome,
  parseGeneratorOutcome,
  parseHealOutcome,
  parsePlanCases,
} from '../server/services/engines/agent-mcp.js'
import { normalizeEngineName } from '../server/services/scenario.js'

test('引擎名归一化：默认 agent-mcp，未知值回落，legacy-cli 显式保留', () => {
  assert.equal(normalizeEngineName(''), 'agent-mcp')
  assert.equal(normalizeEngineName('legacy-cli'), 'legacy-cli')
  assert.equal(normalizeEngineName('agent-mcp'), 'agent-mcp')
  assert.equal(normalizeEngineName('mom-cli'), 'agent-mcp')
})

test('legacy-cli：pipeline argv 保持既有契约（--no-run / --resume / --fixtures / --workers）', () => {
  const base = {
    cliPath: '/x/dist/bin/scenario-copilot.js',
    outlinePath: '/outlines/a.md',
    targetUrl: 'https://app.example.test/#/',
    workspace: '/ws',
    specDir: '/out/scripts',
    scriptPath: '/out/scripts/a.spec.ts',
    stateKey: 'trellis:T1::a.md',
    stage: 'execute',
    config: { maxHealingRetries: 1, testTimeoutMs: 90_000 },
    input: {},
    noRun: true,
  }
  const args = buildPipelineArgs(base)
  assert.equal(args[0], base.cliPath)
  assert.deepEqual(args.slice(1, 5), ['pipeline', '--outline', '/outlines/a.md', '--api-url'])
  assert.ok(args.includes('--no-run'))
  assert.ok(args.includes('--test-timeout'))
  assert.equal(args[args.indexOf('--test-timeout') + 1], '90000')

  // no-run 只在 execute 阶段追加；其它阶段不追加。
  const verify = buildPipelineArgs({ ...base, stage: 'verify' })
  assert.ok(!verify.includes('--no-run'))

  const resumed = buildPipelineArgs({
    ...base,
    fixturesPath: '/proj/fixtures.json',
    allowFixtureScripts: true,
    input: { resume: true, onlyFailed: true, onlyCases: [3, 7], grep: 'CASE' },
  })
  assert.ok(resumed.includes('--resume'))
  assert.ok(resumed.includes('--only-failed'))
  assert.equal(resumed[resumed.indexOf('--fixtures') + 1], path.resolve('/proj/fixtures.json'))
  assert.ok(resumed.includes('--allow-fixture-scripts'))
  assert.equal(resumed[resumed.indexOf('--only-cases') + 1], '3,7')
  assert.equal(resumed[resumed.indexOf('--grep') + 1], 'CASE')
})

test('legacy-cli：outline argv 与 outline/pipeline env', () => {
  const args = buildOutlineArgs({
    cliPath: '/x/dist/bin/scenario-copilot.js',
    inputFile: '/tmp/req.md',
    title: 'T'.repeat(200),
    notes: '要点',
    requirementId: 'R1',
    targetRoute: '#/list',
    caseCount: 99,
  })
  assert.deepEqual(args.slice(0, 4), ['/x/dist/bin/scenario-copilot.js', 'outline', '--json', '--input'])
  assert.equal(args[args.indexOf('--title') + 1].length, 120)
  assert.equal(args[args.indexOf('--cases') + 1], '50')

  const outlineEnv = buildOutlineEnv({
    baseEnv: {},
    config: { llmApiKey: 'k', llmModel: 'm', canonicalPack: '', outlineTimeoutMs: 60_000 },
  })
  assert.equal(outlineEnv.MOM_LLM_API_KEY, 'k')
  assert.equal(outlineEnv.MOM_LLM_TIMEOUT, '60')
  assert.deepEqual(canonicalEnv(''), { MOM_CANONICAL_HELPERS: 'none', MOM_CANONICAL_PACK: 'core' })

  const env = buildPipelineEnv({
    baseEnv: {},
    config: { timeoutMs: 600_000, canonicalPack: 'sample-app', fixturesBaseUrl: 'https://api.test' },
    targetUrl: 'https://app.test',
    username: 'u',
    password: 'p',
    orgName: 'o',
    momRoot: '/mom',
    fixturesPath: '/proj/fixtures.json',
    fixtureToken: 'tok',
  })
  assert.equal(env.MOM_TARGET_URL, 'https://app.test')
  assert.equal(env.MOM_TEST_TIMEOUT, '120000')
  assert.equal(env.MOM_TOKEN, 'tok')
  assert.equal(env.MOM_FIXTURES, path.resolve('/proj/fixtures.json'))
  assert.equal(env.MOM_CANONICAL_PACK, 'sample-app')
  assert.equal(env.MOM_CANONICAL_HELPERS, 'canonical')
})

test('legacy-cli：findCliRoot 只认已构建的 CLI 目录', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-root-'))
  try {
    assert.equal(findCliRoot([dir]), undefined)
    const built = path.join(dir, 'packages', 'scenario-copilot')
    fs.mkdirSync(path.join(built, 'dist', 'bin'), { recursive: true })
    fs.writeFileSync(path.join(built, 'dist', 'bin', 'scenario-copilot.js'), '// cli')
    assert.equal(findCliRoot([dir, built]), built)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('agent-mcp：CASE 标注解析（automatable / manual / unsupported + 中文）', () => {
  const markdown = [
    '# 大纲',
    '',
    '### CASE-001 列表筛选',
    '',
    '- automatable：走页面筛选与断言',
    '',
    '### CASE-002 双会话审批',
    '',
    '- unsupported：并发竞态无法构造',
    '',
    '### CASE-003 主观视觉判断',
    '',
    '- 手工：需人工比对',
    '',
    '### CASE-004 未标注用例',
    '',
    '1. 打开页面',
    '',
    '#### CASE-005 四级标题用例',
    '',
    '##### Steps',
    '1. 兼容四级标题',
    '- manual：四级标题同样可解析',
  ].join('\n')
  const cases = parsePlanCases(markdown)
  assert.deepEqual(
    cases.map((item) => [item.id, item.status, item.annotated]),
    [
      ['CASE-001', 'automatable', true],
      ['CASE-002', 'unsupported', true],
      ['CASE-003', 'manual', true],
      ['CASE-004', 'automatable', false],
      ['CASE-005', 'manual', true],
    ],
  )
  assert.equal(outlineSeedNotes('## 前置 seed\n用 seed.spec.ts 进入起始状态').length > 0, true)
})

test('agent-mcp：MCP server 与三类 Agent prompt 的关键约束', () => {
  const server = buildPlaywrightMcpServer({ configPath: '/p/playwright.config.ts' })
  assert.equal(server.name, 'playwright-test')
  assert.deepEqual(server.args.slice(0, 4), [
    'playwright',
    'run-test-mcp-server',
    '--headless',
    '-c',
  ])

  const planner = buildPlannerPrompt({ prdText: 'PRD', targetUrl: 'https://app.test', route: '#/a' })
  assert.match(planner, /automatable \/ manual \/ unsupported/)
  assert.match(planner, /planner_setup_page/)
  assert.match(planner, /#\/a/)
  // curated 预检硬要求 `## 覆盖映射`，提示词必须显式要求，否则 Planner 产出过不了预检。
  assert.match(planner, /## 覆盖映射/)

  const longPrd = `${'需求背景文本填充段落。\n'.repeat(2500)}\nAC99 最后一条验收点`
  assert.ok(longPrd.length > 20_000, '测试夹具需超过旧 16k 阈值以验证 40k 上限')
  const longPlanner = buildPlannerPrompt({ prdText: longPrd, targetUrl: 'https://app.test' })
  assert.match(longPlanner, /AC99 最后一条验收点/)

  const over40kPrd = `${'A'.repeat(40_500)}\nAC100 超出上限验收点`
  const cappedPlanner = buildPlannerPrompt({ prdText: over40kPrd, targetUrl: 'https://app.test' })
  assert.doesNotMatch(cappedPlanner, /AC100 超出上限验收点/)

  const cov = checkPrdCoverage(
    [
      'AC1 登录',
      '- [ ] AC-2：列表筛选（checkbox 风格）',
      '- [x] **AC3** 详情',
      '| AC4 | 表格验收点 |',
      '系统应支持 AC5 导出操作',
      '- [ ] F1：配置校验',
      '[F3] 导出',
      '升级到 F5 版本，接口 /api/AC2，防火墙 F 1 规则',
    ].join('\n'),
    '### CASE-001 [AC1][AC2][AC4] 登录与列表\n- automatable',
  )
  assert.deepEqual(cov.required, ['AC1', 'AC2', 'AC3', 'AC4', 'AC5', 'F1', 'F3'])
  assert.deepEqual(cov.covered, ['AC1', 'AC2', 'AC4'])
  assert.deepEqual(cov.missing, ['AC3', 'AC5', 'F1', 'F3'])

  const generator = buildGeneratorPrompt({
    caseId: 'CASE-001',
    caseTitle: '列表',
    specPath: '/e2e/case-001.spec.ts',
    targetUrl: 'https://app.test',
    explorationNotes: '左树右表：.category-tree / .category-summary-name',
  })
  assert.match(generator, /generator_write_test/)
  assert.match(generator, /\/e2e\/case-001\.spec\.ts/)
  assert.match(generator, /test\('CASE-001 \.\.\.'/)
  assert.match(generator, /禁止写死 URL 与账号/)
  assert.match(generator, /禁止使用 grep/)
  assert.match(generator, /precondition-unmet/)
  assert.match(generator, /\.category-summary-name/)

  // 无 AC 编号的纯复选框 PRD：确定性提取并注入 Planner 清单，覆盖校验对齐生效
  const cbPrd = '# 验收标准\n- [ ] 页面展示左树右表结构\n- [x] 查询后清除列表勾选\n- [ ] 名称重复校验\n'
  const cbExtracted = extractPrdCriteria(cbPrd)
  assert.equal(cbExtracted.mode, 'checkbox')
  assert.deepEqual(
    cbExtracted.items.map((item) => item.id),
    ['AC1', 'AC2', 'AC3'],
  )
  const cbPlanner = buildPlannerPrompt({ prdText: cbPrd, targetUrl: 'https://app.test' })
  assert.match(cbPlanner, /必须覆盖的验收点清单/)
  assert.match(cbPlanner, /- AC1: 页面展示左树右表结构/)
  const cbCov = checkPrdCoverage(
    cbPrd,
    '### CASE-001 [AC1] 左树右表\n- automatable\n\n## 覆盖映射\n| AC1 | CASE-001 |',
  )
  assert.deepEqual(cbCov, { required: ['AC1', 'AC2', 'AC3'], covered: ['AC1'], missing: ['AC2', 'AC3'] })

  assert.equal(
    outlineExplorationNotes('# 大纲\n\n## 探索观察\n真实节点 .weint-dialog\n\n### CASE-001 用例'),
    '真实节点 .weint-dialog',
  )
  assert.deepEqual(
    parseGeneratorOutcome('确认 maxlength=100\n{"outcome":"product-bug","reason":"maxlength 截断"}'),
    { outcome: 'product-bug', reason: 'maxlength 截断' },
  )
  assert.deepEqual(
    parseGeneratorOutcome(`await test.fixme('PRECONDITION_UNMET: 无第 2 页数据')`),
    { outcome: 'precondition-unmet', reason: '无第 2 页数据' },
  )
  assert.deepEqual(parseGeneratorOutcome('普通结束文本'), { outcome: 'generated', reason: '' })

  // ensureActionTimeoutConfig：缺失时生成带 actionTimeout 包装配置，已有或不存在时原样返回
  assert.equal(ensureActionTimeoutConfig('/nonexistent/playwright.config.ts'), '/nonexistent/playwright.config.ts')
  const tmpCfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-wrap-test-'))
  try {
    const withTimeout = path.join(tmpCfgDir, 'with.config.ts')
    fs.writeFileSync(withTimeout, 'export default { use: { actionTimeout: 10000 } }\n')
    assert.equal(ensureActionTimeoutConfig(withTimeout, { tmpDir: tmpCfgDir }), withTimeout)

    const noTimeout = path.join(tmpCfgDir, 'no.config.ts')
    fs.writeFileSync(noTimeout, 'export default { use: { headless: true } }\n')
    const wrapped = ensureActionTimeoutConfig(noTimeout, { tmpDir: tmpCfgDir })
    assert.notEqual(wrapped, noTimeout)
    assert.match(fs.readFileSync(wrapped, 'utf8'), /actionTimeout: 15000/)
  } finally {
    fs.rmSync(tmpCfgDir, { recursive: true, force: true })
  }

  // AC 组批量划分、批量提示词与结果解析
  const grouped = groupCasesByAc(
    [
      { id: 'CASE-001', title: '[AC1] 列表' },
      { id: 'CASE-002', title: '[AC1] 搜索' },
      { id: 'CASE-003', title: '[AC1] 重置' },
      { id: 'CASE-004', title: '[AC2] 新增' },
    ],
    { maxGroupSize: 2 },
  )
  assert.deepEqual(
    grouped.map((g) => [g.groupKey, g.cases.map((c) => c.id)]),
    [
      ['AC1', ['CASE-001', 'CASE-002']],
      ['AC1', ['CASE-003']],
      ['AC2', ['CASE-004']],
    ],
  )
  const batchPrompt = buildBatchGeneratorPrompt({
    groupKey: 'AC1',
    items: [
      { id: 'CASE-001', title: '列表', specPath: '/e2e/CASE-001.spec.ts', caseBody: '1. 查看' },
      { id: 'CASE-002', title: '搜索', specPath: '/e2e/CASE-002.spec.ts', caseBody: '1. 查询' },
    ],
    targetUrl: 'https://app.test',
  })
  assert.match(batchPrompt, /批量固化 \[AC1\] 组的 2 个关联 CASE/)
  assert.match(batchPrompt, /最终产物文件：\/e2e\/CASE-001\.spec\.ts/)
  assert.match(batchPrompt, /最终产物文件：\/e2e\/CASE-002\.spec\.ts/)
  const parsedBatch = parseBatchGeneratorOutcome(
    '已完成。\n{"cases":[{"id":"CASE-001","outcome":"generated"},{"id":"CASE-002","outcome":"precondition-unmet","reason":"缺第2页"}]}',
  )
  assert.equal(parsedBatch.get('CASE-001')?.outcome, 'generated')
  assert.deepEqual(parsedBatch.get('CASE-002'), {
    outcome: 'precondition-unmet',
    reason: '缺第2页',
  })

  const healer = buildHealerPrompt({
    caseId: 'CASE-001',
    specPath: '/e2e/case-001.spec.ts',
    errorMessage: 'expect failed',
  })
  assert.match(healer, /test_debug/)
  assert.match(healer, /"outcome":"spec-fixed\|product-bug\|blocked"/)
  assert.match(healer, /禁止修改业务源码/)
})

test('agent-mcp：Healer 结论解析与未给结构化输出时回落 blocked', () => {
  assert.deepEqual(
    parseHealOutcome('修复完成。\n{"outcome":"spec-fixed","patchSummary":"waitFor 选择器"}'),
    { outcome: 'spec-fixed', patchSummary: 'waitFor 选择器', fixmeReason: '' },
  )
  assert.equal(
    parseHealOutcome('{"outcome":"product-bug","fixmeReason":"实测 500 vs 预期 200"}').outcome,
    'product-bug',
  )
  assert.match(
    parseHealOutcome(`await test.fixme('PRODUCT_BUG: 实测 500 vs 预期 200')`).fixmeReason,
    /实测 500/,
  )
  const blocked = parseHealOutcome('环境不可用，未能诊断')
  assert.equal(blocked.outcome, 'blocked')
  assert.equal(blocked.patchSummary, '')
})

test('agent-mcp：runSession 走 acp.dispatch call 并注入 playwright-test MCP', async () => {
  const calls = []
  const engine = createAgentMcpEngine({
    config: {},
    pollIntervalMs: 1,
    call: async (method, params) => {
      calls.push([method, params])
      if (method === 'runs.start') return { runId: 'run-1' }
      if (method === 'runs.get') return { runId: 'run-1', status: 'succeeded', summary: 'ok' }
      return null
    },
  })
  const started = []
  const { runId, record } = await engine.runSession({
    label: 'CASE-001',
    prompt: '生成用例',
    cwd: '/repo',
    allowedWriteGlobs: ['tests/e2e/**'],
    onRunStarted: (info) => started.push(info),
  })
  assert.equal(engine.agentLabel(), DEFAULT_AGENT)
  assert.equal(runId, 'run-1')
  assert.equal(record.status, 'succeeded')
  assert.deepEqual(started.map((item) => item.runId), ['run-1'])
  const [method, params] = calls[0]
  assert.equal(method, 'runs.start')
  assert.equal(params.agent, 'opencode')
  assert.equal(params.cwd, '/repo')
  assert.deepEqual(params.mcpServers.map((item) => item.name), ['playwright-test'])
  assert.deepEqual(params.allowedWriteGlobs, ['tests/e2e/**'])
  assert.equal(engine.inflight.size, 0)
})

test('agent-mcp：cancel(runId) 只取消目标会话，无参 cancel() 才全量取消', async () => {
  const cancelled = []
  const gates = {}
  const engine = createAgentMcpEngine({
    config: {},
    pollIntervalMs: 5,
    call: async (method, params) => {
      if (method === 'runs.start') {
        return { runId: params.label === 'A' ? 'acp-a' : 'acp-b' }
      }
      if (method === 'runs.get') {
        if (gates[params.runId]) return { runId: params.runId, status: 'cancelled' }
        return { runId: params.runId, status: 'running' }
      }
      if (method === 'runs.cancel') {
        cancelled.push(params.runId)
        gates[params.runId] = true
        return { cancelled: true }
      }
      return null
    },
  })

  const runA = engine.runSession({ label: 'A', prompt: 'p', cwd: '/repo' })
  const runB = engine.runSession({ label: 'B', prompt: 'p', cwd: '/repo' })
  while (engine.inflight.size < 2) await new Promise((r) => setTimeout(r, 5))

  await engine.cancel('acp-a')
  assert.deepEqual(cancelled, ['acp-a'])
  assert.equal(engine.inflight.has('acp-b'), true)
  await runA

  await engine.cancel()
  assert.deepEqual(cancelled, ['acp-a', 'acp-b'])
  await runB
  assert.equal(engine.inflight.size, 0)
})

test('acp.dispatch 不可用时引擎报明确错误（capability 版本 / 缺失）', async () => {
  const err = new Error('capability 不可用: acp.dispatch')
  await assert.rejects(
    async () => {
      const engine = createAgentMcpEngine({
        config: {},
        call: async () => {
          throw err
        },
      })
      await engine.runSession({ label: 'x', prompt: 'p', cwd: '/repo' })
    },
    /capability 不可用: acp\.dispatch/,
  )
})

test('agent-mcp：批量超时放大、探索实测标题识别、探索观察要求与参考 spec 注入', async () => {
  const { computeBatchTimeoutMs } = await import('../server/services/engines/agent-mcp.js')
  assert.equal(computeBatchTimeoutMs(600_000, 1), 600_000)
  assert.equal(computeBatchTimeoutMs(600_000, 3), 1_260_000)
  assert.equal(computeBatchTimeoutMs(3 * 60 * 60_000, 6), 4 * 60 * 60_000)
  assert.equal(computeBatchTimeoutMs(0, 2), Math.round(30 * 60_000 * 1.55))
  assert.equal(computeBatchTimeoutMs('x', 0), 30 * 60_000)

  const outline = [
    '# 大纲',
    '',
    '## 探索实测与现状说明',
    '- 根节点 .page-root',
    '',
    '## 前置 Seed 依赖',
    '- 共享数据 A',
    '',
    '### CASE-001 [AC1] 列表',
    '- automatable',
  ].join('\n')
  assert.equal(outlineExplorationNotes(outline), '- 根节点 .page-root')
  assert.equal(
    outlineExplorationNotes('## 页面结构与已核实选择器\n- .x\n\n## 测试用例\n### CASE-001 a'),
    '- .x',
  )

  assert.match(buildPlannerPrompt({ prdText: 'PRD', targetUrl: 'https://app.test' }), /## 探索观察/)

  const single = buildGeneratorPrompt({
    caseId: 'CASE-001',
    caseTitle: '列表',
    specPath: '/e2e/CASE-001.spec.ts',
    referenceSpec: "const rows = (page) => page.locator('.table-row')",
  })
  assert.match(single, /同目录已验证 spec 参考/)
  assert.match(single, /const rows = /)

  const batch = buildBatchGeneratorPrompt({
    groupKey: 'AC1',
    items: [
      { id: 'CASE-001', title: '列表', specPath: '/e2e/CASE-001.spec.ts' },
      { id: 'CASE-002', title: '搜索', specPath: '/e2e/CASE-002.spec.ts' },
    ],
    referenceSpec: "const rows = (page) => page.locator('.table-row')",
  })
  assert.match(batch, /只启动一次 Playwright 验收/)
  assert.match(batch, /同目录已验证 spec 参考/)
})
