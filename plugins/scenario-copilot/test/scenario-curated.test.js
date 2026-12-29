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
  buildCuratedCommand,
  buildSeedScriptCommand,
  outlineShape,
  parsePlaywrightJson,
  playwrightConfigOf,
  resolvePlaywrightBin,
  resolveSeedScript,
  specEnvWarning,
} from '../server/services/curated.js'
import {
  CURATED_OUTLINES,
  CURATED_SPECS,
  FAKE_PLAYWRIGHT_BIN,
  appConfig,
  writeAppTree,
  writePlaywrightControl,
} from './fixtures/app-fixtures.js'

const ID = 'scenario-copilot'
const MODULE = fileURLToPath(new URL('../index.js', import.meta.url))

test('大纲形状：覆盖映射两种写法 + §CASE- 条数', () => {
  const markdown = outlineShape('# 大纲\n\n## 覆盖映射\n\n### CASE-001 列表\n\n### CASE-002 详情\n')
  assert.equal(markdown.hasCoverageMap, true)
  assert.equal(markdown.caseCount, 2)

  const blockquote = outlineShape('# 大纲\n\n> **覆盖映射**\n\n### CASE-001 列表\n')
  assert.equal(blockquote.hasCoverageMap, true)
  assert.equal(blockquote.caseCount, 1)

  const invalid = outlineShape('# 大纲\n\n- 用例一\n')
  assert.equal(invalid.hasCoverageMap, false)
  assert.equal(invalid.caseCount, 0)
})

test('Playwright JSON reporter 解析：递归 suites、per-case 状态与失败清单', () => {
  const report = JSON.stringify({
    suites: [
      {
        title: 'app-curated.spec.ts',
        file: 'app-curated.spec.ts',
        specs: [
          {
            title: 'run-001 示例分类',
            ok: true,
            tests: [{ results: [{ status: 'passed', duration: 1200 }] }],
          },
        ],
        suites: [
          {
            title: '分组 A',
            specs: [
              {
                title: 'run-004 示例日志',
                ok: false,
                tests: [{ results: [{ status: 'failed', duration: 40 }] }],
              },
            ],
          },
        ],
      },
    ],
    stats: { expected: 2, unexpected: 1, skipped: 0 },
  })
  const parsed = parsePlaywrightJson(`noise before json\n${report}`)
  assert.equal(parsed.caseResults.length, 2)
  assert.equal(parsed.caseResults[0].title, 'app-curated.spec.ts › run-001 示例分类')
  assert.equal(parsed.caseResults[0].status, 'passed')
  assert.equal(parsed.caseResults[0].durationMs, 1200)
  assert.equal(parsed.caseResults[1].title, 'app-curated.spec.ts › 分组 A › run-004 示例日志')
  assert.equal(parsed.caseResults[1].status, 'failed')
  assert.deepEqual(parsed.failedTests, ['app-curated.spec.ts › 分组 A › run-004 示例日志'])
  assert.deepEqual(parsed.stats, { expected: 2, unexpected: 1, skipped: 0, flaky: 0 })
  assert.equal(parsePlaywrightJson('not json'), null)
  assert.equal(parsePlaywrightJson('{"suites":{}}'), null)
})

test('Playwright JSON reporter：test.fixme/skip 的 spec 必须记 skipped 而不是 passed', () => {
  // 真实 runner 输出：fixme 的 spec 是 ok:true + results[].status='skipped'，
  // 先判 ok:true 会把 blocked 用例伪装成 passed。
  const report = JSON.stringify({
    suites: [
      {
        title: 'app-curated/CASE-007.spec.ts',
        specs: [
          {
            title: 'CASE-007 PRECONDITION_UNMET: 每页最小 10 条',
            ok: true,
            tests: [
              {
                expectedStatus: 'skipped',
                annotations: [{ type: 'fixme' }],
                results: [{ status: 'skipped', duration: 0 }],
              },
            ],
          },
          {
            title: 'CASE-014 正常跑绿',
            ok: true,
            tests: [{ results: [{ status: 'passed', duration: 1500 }] }],
          },
        ],
      },
    ],
    stats: { expected: 1, unexpected: 0, skipped: 1, flaky: 0 },
  })
  const parsed = parsePlaywrightJson(report)
  assert.equal(parsed.caseResults[0].status, 'skipped')
  assert.equal(parsed.caseResults[1].status, 'passed')
  assert.equal(parsed.failedTests.length, 0)
  assert.equal(parsed.stats.skipped, 1)
})

test('curated 命令构造与 Playwright 入口解析', () => {
  const jsBin = '/x/node_modules/@playwright/test/cli.js'
  const command = buildCuratedCommand({
    bin: jsBin,
    specDir: '/tmp/spec',
    specs: ['a.spec.ts', 'b.spec.ts'],
    configPath: '/tmp/spec/playwright.config.ts',
  })
  assert.equal(command.file, process.execPath)
  assert.deepEqual(command.args, [
    jsBin,
    'test',
    'a.spec.ts',
    'b.spec.ts',
    '--config=/tmp/spec/playwright.config.ts',
    '--reporter=json',
  ])
  assert.equal(command.cwd, path.resolve('/tmp/spec'))

  const shellBin = buildCuratedCommand({ bin: '/usr/local/bin/playwright', specDir: '/tmp/spec' })
  assert.equal(shellBin.file, '/usr/local/bin/playwright')
  assert.deepEqual(shellBin.args, ['test', '--reporter=json'])

  const resolved = resolvePlaywrightBin({ configured: FAKE_PLAYWRIGHT_BIN })
  assert.equal(resolved.bin, path.resolve(FAKE_PLAYWRIGHT_BIN))
  assert.equal(resolved.source, 'config')
  assert.deepEqual(resolvePlaywrightBin({}), { bin: '', source: 'missing' })
  assert.equal(resolvePlaywrightBin({ configured: '/x/nope/cli.js' }).source, 'missing-config')
})

test('curated 初始化脚本解析：相对 curatedSpecDir、绝对路径原样、cwd 为脚本目录', () => {
  const specDir = '/tmp/spec-dir'
  assert.equal(
    resolveSeedScript(specDir, 'curated-seed.mjs'),
    path.resolve(specDir, 'curated-seed.mjs'),
  )
  assert.equal(
    resolveSeedScript(specDir, '/opt/seed/curated-seed.mjs'),
    path.resolve('/opt/seed/curated-seed.mjs'),
  )
  assert.equal(resolveSeedScript(specDir, '   '), '')

  const seedScript = path.resolve('/opt/seed/curated-seed.mjs')
  const nodeCommand = buildSeedScriptCommand(seedScript)
  assert.equal(nodeCommand.file, process.execPath)
  assert.deepEqual(nodeCommand.args, [seedScript])
  assert.equal(nodeCommand.cwd, path.dirname(seedScript))

  const binCommand = buildSeedScriptCommand(path.resolve('/opt/seed/seed.sh'))
  assert.equal(binCommand.file, path.resolve('/opt/seed/seed.sh'))
  assert.deepEqual(binCommand.args, [])
  assert.equal(binCommand.cwd, path.dirname(path.resolve('/opt/seed/seed.sh')))
})

test('specEnvWarning：写死地址/凭据时提示，参数化后不再提示', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-warning-'))
  try {
    const specDir = path.join(dir, 'specs')
    fs.mkdirSync(specDir, { recursive: true })
    fs.writeFileSync(
      path.join(specDir, 'hardcoded.spec.ts'),
      "const BASE = 'https://app.example.test/#/'\n" +
        "await page.getByLabel('用户名').first().fill('demo-user')\n",
      'utf8',
    )
    assert.match(specEnvWarning(specDir, ['hardcoded.spec.ts']), /写死/)

    fs.writeFileSync(
      path.join(specDir, 'parameterized.spec.ts'),
      'const BASE = process.env.MOM_TARGET_URL\nawait page.getByLabel("用户名").fill(process.env.MOM_USERNAME)\n',
      'utf8',
    )
    assert.equal(specEnvWarning(specDir, ['parameterized.spec.ts']), '')

    fs.writeFileSync(
      path.join(specDir, 'fixture.spec.ts'),
      "const name = fx('rootCategory')\nconst prefix = process.env.MOM_FIXTURE_PREFIX\n",
      'utf8',
    )
    assert.match(specEnvWarning(specDir, ['fixture.spec.ts']), /fixture registry/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('specEnvWarning：playwright.config 缺 actionTimeout 时提示 Agent 会话会挂死', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-timeout-'))
  try {
    const specDir = path.join(dir, 'specs')
    fs.mkdirSync(specDir, { recursive: true })
    fs.writeFileSync(
      path.join(specDir, 'plain.spec.ts'),
      'const BASE = process.env.MOM_TARGET_URL\nawait page.getByLabel("用户名").fill(process.env.MOM_USERNAME)\n',
      'utf8',
    )
    // 默认配置（无 actionTimeout）：Playwright 无限重试，browser_click 会卡到会话超时。
    fs.writeFileSync(
      path.join(specDir, 'playwright.config.ts'),
      'export default { testDir: ".", use: { baseURL: process.env.MOM_TARGET_URL } }\n',
      'utf8',
    )
    assert.match(specEnvWarning(specDir, ['plain.spec.ts']), /actionTimeout/)

    fs.writeFileSync(
      path.join(specDir, 'playwright.config.ts'),
      'export default { testDir: ".", use: { actionTimeout: 15000 } }\n',
      'utf8',
    )
    assert.equal(specEnvWarning(specDir, ['plain.spec.ts']), '')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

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

async function waitRunStatus(baseUrl, id, states, timeoutMs = 20_000) {
  let latest = null
  const reached = await waitFor(
    async () => {
      const { body } = await getJson(baseUrl, `/run?id=${id}`)
      latest = body.run
      return states.includes(latest?.status)
    },
    { timeoutMs, intervalMs: 50 },
  )
  assert.ok(reached, `运行 ${id} 未到 ${states}: ${JSON.stringify(latest)}`)
  return latest
}

test('GET /curated：8 份大纲 + 2 个 spec + playwright 的预检结果', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-ready-'))
  const tree = writeAppTree(dir)
  const { harness, http } = await startPlugin(appConfig({ dir, ...tree }))
  try {
    const curated = await getJson(http.baseUrl, '/curated')
    assert.equal(curated.status, 200)
    assert.equal(curated.body.ready, true)
    assert.deepEqual(curated.body.problems, [])
    assert.equal(curated.body.outlines.length, CURATED_OUTLINES.length)
    assert.ok(
      curated.body.outlines.every(
        (outline) => outline.present && outline.hasCoverageMap && outline.caseCount === 1,
      ),
      JSON.stringify(curated.body.outlines),
    )
    assert.deepEqual(
      curated.body.specs.map((spec) => spec.name),
      CURATED_SPECS,
    )
    assert.ok(curated.body.specs.every((spec) => spec.present && spec.size > 0))
    assert.equal(curated.body.playwright.source, 'config')
    assert.equal(
      curated.body.playwright.configPath,
      path.join(tree.specDir, 'playwright.config.ts'),
    )
    assert.match(curated.body.specEnvWarning, /写死/)

    const queue = await getJson(http.baseUrl, '/queue')
    assert.deepEqual(queue.body, { concurrency: 1, running: [], queued: [], retrying: [] })

    const defaults = await getJson(http.baseUrl, '/defaults')
    assert.equal(defaults.body.canRunCurated, true)
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('curated 清单默认空：未配置时预检报配置错误且不创建运行记录', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-unconfigured-'))
  const tree = writeAppTree(dir)
  // 不传 curatedOutlines / curatedSpecs：插件默认清单为空，不得回退到任何内置任务。
  const { harness, http } = await startPlugin(
    appConfig({ dir, outlinesDir: tree.outlinesDir, specDir: tree.specDir }),
  )
  try {
    const curated = await getJson(http.baseUrl, '/curated')
    assert.equal(curated.status, 200)
    assert.equal(curated.body.ready, false)
    assert.deepEqual(curated.body.outlines, [])
    assert.deepEqual(curated.body.specs, [])
    assert.equal(curated.body.problems[0].code, 'curated-unconfigured')

    const rejected = await postJson(http.baseUrl, '/regressions/curated', { noRun: true })
    assert.equal(rejected.status, 400)
    assert.equal(rejected.body.code, 2011)
    assert.match(rejected.body.error, /curatedOutlines/)
    assert.match(rejected.body.error, /curatedSpecs/)
    assert.equal(rejected.body.detail.problems[0].code, 'curated-unconfigured')

    const history = await getJson(http.baseUrl, '/history')
    assert.deepEqual(history.body.runs, [], '未配置清单不得创建运行记录')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('GET /curated 缺大纲 / 缺 spec：ready=false 且带问题码', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-missing-'))
  const tree = writeAppTree(dir, { outlines: CURATED_OUTLINES.length - 1, specs: 1 })
  const { harness, http } = await startPlugin(
    appConfig({
      dir,
      ...tree,
      overrides: { curatedOutlines: CURATED_OUTLINES, curatedSpecs: CURATED_SPECS },
    }),
  )
  try {
    const curated = await getJson(http.baseUrl, '/curated')
    assert.equal(curated.body.ready, false)
    const codes = curated.body.problems.map((problem) => problem.code)
    assert.ok(codes.includes('outline-missing'), JSON.stringify(codes))
    assert.ok(codes.includes('spec-missing'), JSON.stringify(codes))
    const missingOutline = curated.body.outlines.find((outline) => !outline.present)
    assert.equal(missingOutline.name, CURATED_OUTLINES.at(-1))

    const rejected = await postJson(http.baseUrl, '/regressions/curated', {
      targetUrl: 'https://app.example.test/#/',
    })
    assert.equal(rejected.status, 400)
    assert.equal(rejected.body.code, 2011)
    assert.ok(rejected.body.detail.problems.length >= 2)
    const history = await getJson(http.baseUrl, '/history')
    assert.deepEqual(history.body.runs, [], '预检未通过不得创建运行记录')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('POST /regressions/curated noRun：只记录预检结果、不启动 Playwright（Q5）', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-prcheck-'))
  const tree = writeAppTree(dir)
  const { traceFile } = writePlaywrightControl(tree.specDir, {
    traceFile: path.join(dir, 'playwright-trace.txt'),
  })
  const { harness, http } = await startPlugin(appConfig({ dir, ...tree }))
  try {
    const started = await postJson(http.baseUrl, '/regressions/curated', { noRun: true })
    assert.equal(started.status, 202)
    const run = started.body.run
    assert.equal(run.kind, 'curated')
    assert.equal(run.noRun, true)
    assert.equal(run.status, 'succeeded')
    assert.equal(run.exitCode, 0)
    assert.match(run.specEnvWarning, /写死/)

    const detail = await getJson(http.baseUrl, `/run?id=${run.id}`)
    assert.match(detail.body.run.logs, /预检通过/)
    assert.match(detail.body.run.logs, /noRun=true/)
    assert.equal(fs.existsSync(traceFile), false, 'noRun 不应 spawn Playwright')

    // POST /regressions body.mode='curated' 走同一入口。
    const viaGroup = await postJson(http.baseUrl, '/regressions', { mode: 'curated', noRun: true })
    assert.equal(viaGroup.status, 202)
    assert.equal(viaGroup.body.run.kind, 'curated')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('curated 运行标识：通用标题 + 按项目区分的 subjectKey', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-identity-'))
  const tree = writeAppTree(dir)
  const { harness, http } = await startPlugin(appConfig({ dir, ...tree }))
  try {
    const started = await postJson(http.baseUrl, '/regressions/curated', { noRun: true })
    assert.equal(started.status, 202)
    const run = started.body.run
    assert.equal(run.subject.title, 'Curated 回归')
    assert.equal(run.taskTitle, 'Curated 回归')
    const projectKey = path.basename(path.join(dir, 'ws'))
    assert.equal(run.subjectKey, `curated:${projectKey}`)
    assert.equal(run.subject.key, run.subjectKey)
    for (const value of [run.subject.title, run.taskTitle, run.subjectKey]) {
      assert.doesNotMatch(value, /run-00|sample-app|示例列表/i)
    }
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('curated 回归直接执行既有 spec：per-case 结果来自 JSON reporter', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-run-'))
  const tree = writeAppTree(dir)
  writePlaywrightControl(tree.specDir, { traceFile: path.join(dir, 'playwright-trace.txt') })
  const { harness, http } = await startPlugin(appConfig({ dir, ...tree }))
  try {
    const started = await postJson(http.baseUrl, '/regressions/curated', {
      targetUrl: 'https://app.example.test/#/',
    })
    assert.equal(started.status, 202)
    const final = await waitRunStatus(http.baseUrl, started.body.run.id, ['succeeded'], 20_000)
    assert.equal(final.exitCode, 0)
    // 2 个 spec × 每个 2 条用例；标题保留 `spec 文件 › 用例` 便于定位。
    assert.equal(final.caseResults.length, 4)
    assert.equal(final.caseResults[0].title, 'app-curated.spec.ts › run-001 示例列表')
    assert.equal(final.caseResults[0].status, 'passed')
    assert.deepEqual(final.failedTests, [])
    assert.equal(final.quality.executionFailed, false)
    assert.equal(final.quality.experimental, false)
    assert.equal(final.quality.gate, 'passed')
    assert.match(final.logs, /--reporter=json/)
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('curated 回归有人工用例失败：run=failed 且带失败清单', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-fail-'))
  const tree = writeAppTree(dir)
  writePlaywrightControl(tree.specDir, {
    fail: true,
    traceFile: path.join(dir, 'playwright-trace.txt'),
  })
  const { harness, http } = await startPlugin(appConfig({ dir, ...tree }))
  try {
    const started = await postJson(http.baseUrl, '/regressions/curated', {})
    assert.equal(started.status, 202)
    const final = await waitRunStatus(http.baseUrl, started.body.run.id, ['failed'], 20_000)
    assert.equal(final.exitCode, 1)
    assert.equal(final.failedTests.length, 2)
    assert.equal(final.quality.executionFailed, true)
    assert.equal(
      final.caseResults.find((item) => item.status === 'failed').title,
      'app-curated.spec.ts › run-001 示例列表',
    )
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('regressions/preflight mode=curated 复用预检；curated 运行不支持续跑', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-preflight-'))
  const tree = writeAppTree(dir)
  writePlaywrightControl(tree.specDir, { traceFile: path.join(dir, 'playwright-trace.txt') })
  const { harness, http } = await startPlugin(appConfig({ dir, ...tree }))
  try {
    const preflight = await postJson(http.baseUrl, '/regressions/preflight', { mode: 'curated' })
    assert.equal(preflight.status, 200)
    assert.equal(preflight.body.ready, true)
    assert.equal(preflight.body.outlines.length, CURATED_OUTLINES.length)
    assert.equal(preflight.body.specs.length, CURATED_SPECS.length)

    const started = await postJson(http.baseUrl, '/regressions/curated', { noRun: true })
    const resumed = await postJson(http.baseUrl, '/runs/resume', {
      id: started.body.run.id,
      action: 'only-failed',
    })
    // 插件子进程里的 PluginError 经 RPC 映射为 502，但错误消息仍是 2014 语义。
    assert.equal(resumed.status, 502)
    assert.match(resumed.body.error, /curated 回归不支持续跑/)
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('curated 预检只读：curatedSeedScripts 缺失/为空报错且不执行脚本', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-seed-preflight-'))
  const tree = writeAppTree(dir)
  const marker = path.join(dir, 'should-not-run.txt')
  fs.writeFileSync(path.join(tree.specDir, 'empty-seed.mjs'), '', 'utf8')
  fs.writeFileSync(
    path.join(tree.specDir, 'should-not-run.mjs'),
    `import fs from 'node:fs'\n` + `fs.writeFileSync(${JSON.stringify(marker)}, 'ran', 'utf8')\n`,
    'utf8',
  )
  const { harness, http } = await startPlugin(
    appConfig({
      dir,
      ...tree,
      overrides: {
        curatedSeedScripts: ['missing-seed.mjs', 'empty-seed.mjs', 'should-not-run.mjs'],
      },
    }),
  )
  try {
    const curated = await getJson(http.baseUrl, '/curated')
    assert.equal(curated.status, 200)
    assert.equal(curated.body.ready, false)
    assert.equal(curated.body.seedScripts.length, 3)
    assert.equal(curated.body.seedScripts[0].present, false)
    assert.equal(curated.body.seedScripts[1].present, true)
    assert.equal(curated.body.seedScripts[2].present, true)
    const codes = curated.body.problems.map((problem) => problem.code)
    assert.ok(codes.includes('seed-script-missing'), JSON.stringify(codes))
    assert.ok(codes.includes('seed-script-empty'), JSON.stringify(codes))
    assert.equal(fs.existsSync(marker), false)

    const rejected = await postJson(http.baseUrl, '/regressions/curated', {})
    assert.equal(rejected.status, 400)
    assert.equal(rejected.body.code, 2011)
    assert.ok(
      rejected.body.detail.problems.some((problem) => problem.code === 'seed-script-missing'),
    )
    const history = await getJson(http.baseUrl, '/history')
    assert.deepEqual(history.body.runs, [], '预检缺 seed 脚本不得创建运行记录')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('curated 初始化脚本按顺序先于 Playwright 执行，env/cwd 正确且重复运行幂等', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-seed-order-'))
  const tree = writeAppTree(dir)
  const traceFile = path.join(dir, 'order-trace.jsonl')
  const seedNames = ['curated-seed.mjs', 'curated-seed-2.mjs']
  for (const name of seedNames) {
    fs.writeFileSync(
      path.join(tree.specDir, name),
      `import fs from 'node:fs'\n` +
        `fs.appendFileSync(${JSON.stringify(traceFile)}, JSON.stringify({\n` +
        `  event: 'seed',\n` +
        `  name: ${JSON.stringify(name)},\n` +
        `  cwd: process.cwd(),\n` +
        `  targetUrl: process.env.MOM_TARGET_URL,\n` +
        `  username: process.env.MOM_USERNAME,\n` +
        `  password: process.env.MOM_PASSWORD,\n` +
        `  orgName: process.env.MOM_ORG_NAME,\n` +
        `}) + '\\n')\n`,
      'utf8',
    )
  }
  writePlaywrightControl(tree.specDir, { traceFile })
  const { harness, http } = await startPlugin(
    appConfig({ dir, ...tree, overrides: { curatedSeedScripts: seedNames } }),
  )
  try {
    const events = []
    let seen = 0
    for (let i = 0; i < 2; i += 1) {
      const started = await postJson(http.baseUrl, '/regressions/curated', {})
      assert.equal(started.status, 202)
      const final = await waitRunStatus(http.baseUrl, started.body.run.id, ['succeeded'], 20_000)
      assert.equal(final.exitCode, 0)
      assert.match(final.logs, /初始化脚本完成: curated-seed\.mjs/)
      assert.match(final.logs, /初始化脚本完成: curated-seed-2\.mjs/)
      const lines = fs
        .readFileSync(traceFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
      events.push(...lines.slice(seen))
      seen = lines.length
    }
    // 每次运行：按 curatedSeedScripts 顺序执行两个 seed 脚本，最后才是假 Playwright。
    const seedLines = events.filter((item) => item.event === 'seed')
    assert.equal(seedLines.length, 4)
    for (const seed of seedLines) {
      assert.equal(seed.cwd, tree.specDir)
      assert.equal(seed.targetUrl, 'https://app.example.test/#/')
      assert.equal(seed.username, 'demo-user')
      assert.equal(seed.password, 'test-password')
      assert.equal(seed.orgName, '演示组织')
    }
    const sequence = events.map((item) =>
      item.event === 'seed' ? `seed:${item.name}` : 'playwright',
    )
    assert.deepEqual(sequence, [
      'seed:curated-seed.mjs',
      'seed:curated-seed-2.mjs',
      'playwright',
      'seed:curated-seed.mjs',
      'seed:curated-seed-2.mjs',
      'playwright',
    ])
    for (const event of events.filter((item) => !item.event)) {
      assert.ok(Array.isArray(event.args), 'Playwright 轨迹必须带参数')
      assert.equal(event.cwd, tree.specDir)
    }
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('curated 初始化脚本非零退出：运行 failed 且不启动 Playwright', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-seed-fail-'))
  const tree = writeAppTree(dir)
  const playwrightTrace = path.join(dir, 'playwright-trace.jsonl')
  const marker = path.join(dir, 'seed-ran.txt')
  fs.writeFileSync(
    path.join(tree.specDir, 'failing-seed.mjs'),
    `import fs from 'node:fs'\n` +
      `fs.writeFileSync(${JSON.stringify(marker)}, 'ran', 'utf8')\n` +
      `console.error('seed boom')\n` +
      `process.exit(1)\n`,
    'utf8',
  )
  const secondMarker = path.join(dir, 'seed-after-fail.txt')
  fs.writeFileSync(
    path.join(tree.specDir, 'after-fail-seed.mjs'),
    `import fs from 'node:fs'\n` +
      `fs.writeFileSync(${JSON.stringify(secondMarker)}, 'ran', 'utf8')\n`,
    'utf8',
  )
  writePlaywrightControl(tree.specDir, { traceFile: playwrightTrace })
  const { harness, http } = await startPlugin(
    appConfig({
      dir,
      ...tree,
      overrides: { curatedSeedScripts: ['failing-seed.mjs', 'after-fail-seed.mjs'] },
    }),
  )
  try {
    const started = await postJson(http.baseUrl, '/regressions/curated', {})
    assert.equal(started.status, 202)
    const final = await waitRunStatus(http.baseUrl, started.body.run.id, ['failed'], 20_000)
    assert.equal(final.exitCode, 1)
    assert.match(final.error, /curated 初始化脚本失败/)
    assert.match(final.logs, /seed boom/)
    assert.equal(fs.existsSync(marker), true, '初始化脚本应先被实际执行')
    assert.equal(fs.existsSync(secondMarker), false, '初始化脚本失败后不得继续执行后续脚本')
    assert.equal(fs.existsSync(playwrightTrace), false, '初始化脚本失败不得启动 Playwright')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('curatedSeedScripts 进 settings 白名单且按清单归一化', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-seed-settings-'))
  const tree = writeAppTree(dir)
  const { harness, http } = await startPlugin(appConfig({ dir, ...tree }))
  try {
    const saved = await postJson(http.baseUrl, '/settings', {
      curatedSeedScripts: 'a-seed.mjs, b-seed.mjs',
    })
    assert.equal(saved.status, 200)
    assert.deepEqual(saved.body.values.curatedSeedScripts, ['a-seed.mjs', 'b-seed.mjs'])
    const reread = await getJson(http.baseUrl, '/settings')
    assert.deepEqual(reread.body.values.curatedSeedScripts, ['a-seed.mjs', 'b-seed.mjs'])
    const curated = await getJson(http.baseUrl, '/curated')
    assert.deepEqual(
      curated.body.seedScripts.map((script) => script.name),
      ['a-seed.mjs', 'b-seed.mjs'],
    )
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('curated noRun 跳过初始化脚本与 Playwright', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-seed-norun-'))
  const tree = writeAppTree(dir)
  const marker = path.join(dir, 'seed-ran.txt')
  const playwrightTrace = path.join(dir, 'playwright-trace.jsonl')
  fs.writeFileSync(
    path.join(tree.specDir, 'noop-seed.mjs'),
    `import fs from 'node:fs'\n` + `fs.writeFileSync(${JSON.stringify(marker)}, 'ran', 'utf8')\n`,
    'utf8',
  )
  writePlaywrightControl(tree.specDir, { traceFile: playwrightTrace })
  const { harness, http } = await startPlugin(
    appConfig({ dir, ...tree, overrides: { curatedSeedScripts: ['noop-seed.mjs'] } }),
  )
  try {
    const started = await postJson(http.baseUrl, '/regressions/curated', { noRun: true })
    assert.equal(started.status, 202)
    assert.equal(started.body.run.status, 'succeeded')
    assert.equal(started.body.run.noRun, true)
    const detail = await getJson(http.baseUrl, `/run?id=${started.body.run.id}`)
    assert.match(detail.body.run.logs, /✓ noop-seed\.mjs/)
    assert.match(detail.body.run.logs, /noRun=true/)
    assert.equal(fs.existsSync(marker), false, 'noRun 不得执行初始化脚本')
    assert.equal(fs.existsSync(playwrightTrace), false, 'noRun 不得启动 Playwright')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('playwrightConfigOf 向上级目录查找配置，curated 运行自动带出 seedHash', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-curated-upward-'))
  const tree = writeAppTree(dir)
  // 把 config 放到父目录、specDir 指到子目录 tests/e2e
  const nestedSpecDir = path.join(dir, 'nested', 'tests', 'e2e')
  fs.mkdirSync(nestedSpecDir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'nested', 'playwright.config.ts'), 'export default {}\n', 'utf8')
  fs.writeFileSync(path.join(nestedSpecDir, 'app-curated.spec.ts'), 'test("a", async () => {})\n')
  fs.writeFileSync(path.join(nestedSpecDir, 'seed.spec.ts'), '// curated seed\n')

  const foundConfig = playwrightConfigOf(nestedSpecDir)
  assert.equal(foundConfig, path.join(dir, 'nested', 'playwright.config.ts'))

  const { harness, http } = await startPlugin(
    appConfig({
      dir,
      ...tree,
      overrides: {
        curatedSpecDir: nestedSpecDir,
        curatedSpecs: ['app-curated.spec.ts'],
        curatedOutlines: [CURATED_OUTLINES[0]],
        playwrightBin: FAKE_PLAYWRIGHT_BIN,
      },
    }),
  )
  try {
    const started = await postJson(http.baseUrl, '/regressions/curated', { noRun: true })
    assert.equal(started.status, 202, JSON.stringify(started.body))
    assert.ok(started.body.run.fixtures?.seedHash, 'curated 运行应自动计算 seedHash')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('parsePlaywrightJson：失败用例带出去 ANSI 的单行错误，通过用例没有 error 字段', () => {
  const report = JSON.stringify({
    suites: [
      {
        title: 'a.spec.ts',
        file: 'a.spec.ts',
        specs: [
          {
            title: 'bad',
            ok: false,
            tests: [
              {
                results: [
                  {
                    status: 'failed',
                    duration: 10,
                    error: { message: '\u001b[31mexpect(received)\u001b[39m\n  .toBe(expected)' },
                  },
                ],
              },
            ],
          },
          { title: 'good', ok: true, tests: [{ results: [{ status: 'passed', duration: 5 }] }] },
        ],
      },
    ],
    stats: { expected: 1, unexpected: 1 },
  })
  const parsed = parsePlaywrightJson(report)
  assert.equal(parsed.caseResults[0].error, 'expect(received) .toBe(expected)')
  assert.equal('error' in parsed.caseResults[1], false)
})
