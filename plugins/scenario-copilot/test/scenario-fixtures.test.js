import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  createHarness,
  startHttpServer,
  waitFor,
} from '@trellis-board/test-support/plugin-runtime.js'
import { appConfig, writeAppTree, writeFakeScenario } from './fixtures/app-fixtures.js'

const ID = 'scenario-copilot'
const MODULE = fileURLToPath(new URL('../index.js', import.meta.url))

const RUN_BODY = {
  requirementId: '101',
  title: '需求 101',
  outline: 'outline-a.md',
  targetUrl: 'https://app.example.test/#/',
  noRun: true,
}

const FIXTURE_RESULT = {
  prefix: 'E2E_20260101_ab12',
  runId: '20260101_ab12',
  seedHash: 'aaaa1111bbbb2222',
  registryHash: 'cccc3333dddd4444',
  entityCount: 3,
  cleanup: 'always',
  mutatedReadOnly: [],
}

function readTrace(workDir) {
  const file = path.join(workDir, 'trace.jsonl')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

async function waitRunStatus(baseUrl, id, states, timeoutMs = 20_000) {
  let latest = null
  const reached = await waitFor(
    async () => {
      const { run } = await fetch(`${baseUrl}/api/plugins/${ID}/run?id=${id}`).then((response) => response.json())
      latest = run
      return states.includes(run?.status)
    },
    { timeoutMs, intervalMs: 50 },
  )
  assert.ok(reached, `运行 ${id} 未到 ${states}: ${JSON.stringify(latest)}`)
  return latest
}

/**
 * 真正跑一次生成（假 CLI 落到 trace.jsonl）。插件侧只负责透传：断言参数、env
 * 与结果行，绝不在这里验证 fixtures.json 的解析（那是 core 的事）。
 */
async function generateAndTrace({ overrides = {}, settings = null, control = {} } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-fixtures-'))
  const tree = writeAppTree(dir)
  const fixturesPath = path.join(dir, 'fixtures.json')
  fs.writeFileSync(fixturesPath, JSON.stringify({ version: 1, entities: [] }), 'utf8')
  const fake = writeFakeScenario(dir, control)
  const harness = await createHarness({
    plugins: [
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: appConfig({ dir, fake, ...tree, overrides: { fixturesPath, ...overrides } }),
      },
    ],
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  try {
    const state = harness.supervisor.plugins.get(ID)
    assert.equal(state.status, 'running', `${ID} 未运行: ${state.lastError}`)
    if (settings) {
      const response = await fetch(`${http.baseUrl}/api/plugins/${ID}/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(settings),
      })
      assert.equal(response.status, 200)
    }
    const created = await fetch(`${http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(RUN_BODY),
    })
    assert.equal(created.status, 202)
    const { run } = await created.json()
    await waitRunStatus(http.baseUrl, run.id, ['experimental', 'passed', 'failed'])
    const final = await fetch(`${http.baseUrl}/api/plugins/${ID}/run?id=${run.id}`).then((response) =>
      response.json(),
    )
    return { starts: readTrace(fake.workDir).filter((item) => item.event === 'start'), run: final.run, fixturesPath }
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
}

test('默认不传 fixtures：args 里没有 --fixtures，env 里没有 MOM_FIXTURES', async () => {
  const { starts } = await generateAndTrace({ overrides: { fixturesPath: '' } })
  assert.ok(starts.length >= 1)
  assert.equal(starts[0].command, 'pipeline')
  assert.ok(!starts[0].args.includes('--fixtures'), `unexpected --fixtures in ${starts[0].args.join(' ')}`)
  assert.ok(!starts[0].args.includes('--allow-fixture-scripts'))
  assert.equal(starts[0].fixtures, '')
})

test('fixturesPath 与 allowFixtureScripts 透传成 CLI 参数和 env', async () => {
  const { starts, fixturesPath } = await generateAndTrace({ overrides: { allowFixtureScripts: true } })
  const [start] = starts
  assert.equal(start.command, 'pipeline')
  const index = start.args.indexOf('--fixtures')
  assert.ok(index >= 0, `missing --fixtures: ${start.args.join(' ')}`)
  assert.equal(start.args[index + 1], fixturesPath)
  assert.ok(start.args.includes('--allow-fixture-scripts'))
  // env 与参数同源：插件不改写注册表，只把路径交给 core。
  assert.equal(start.fixtures, fixturesPath)
  assert.equal(start.allowFixtureScripts, '1')
})

test('allowFixtureScripts 默认关闭：只传路径，不带脚本开关', async () => {
  const { starts } = await generateAndTrace()
  const [start] = starts
  assert.ok(start.args.includes('--fixtures'))
  assert.ok(!start.args.includes('--allow-fixture-scripts'))
  assert.equal(start.allowFixtureScripts, '')
})

test('结果行的 fixtures 元数据进入运行记录', async () => {
  const { run } = await generateAndTrace({ control: { fixtures: FIXTURE_RESULT } })
  assert.deepEqual(run.fixtures, FIXTURE_RESULT)
})

test('没有 fixtures 结果行时运行记录的 fixtures 为 null', async () => {
  const { run } = await generateAndTrace()
  assert.equal(run.fixtures, null)
})

test('限流重试沿用同一份 --fixtures 参数（同一命名空间）', async () => {
  const { starts, fixturesPath } = await generateAndTrace({
    control: { llm: '429-once' },
  })
  assert.ok(starts.length >= 2, `expected a retry, got ${starts.length} attempt(s)`)
  const retry = starts[1]
  assert.ok(retry.args.includes('--resume'), `retry must resume: ${retry.args.join(' ')}`)
  const index = retry.args.indexOf('--fixtures')
  assert.ok(index >= 0)
  assert.equal(retry.args[index + 1], fixturesPath)
})

test('settings 读写 fixturesPath / allowFixtureScripts', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-fixtures-settings-'))
  const harness = await createHarness({
    plugins: [
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: { workspaceDir: dir, outlinesDir: path.join(dir, 'outlines') },
      },
    ],
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  try {
    const state = harness.supervisor.plugins.get(ID)
    assert.equal(state.status, 'running', `${ID} 未运行: ${state.lastError}`)

    const initial = await fetch(`${http.baseUrl}/api/plugins/${ID}/settings`).then((response) => response.json())
    assert.equal(initial.values.fixturesPath, '')
    assert.equal(initial.values.allowFixtureScripts, false)

    const saved = await fetch(`${http.baseUrl}/api/plugins/${ID}/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fixturesPath: '/tmp/project/fixtures.json', allowFixtureScripts: true }),
    }).then((response) => response.json())
    assert.equal(saved.values.fixturesPath, '/tmp/project/fixtures.json')
    assert.equal(saved.values.allowFixtureScripts, true)

    const reread = await fetch(`${http.baseUrl}/api/plugins/${ID}/settings`).then((response) => response.json())
    assert.equal(reread.values.fixturesPath, '/tmp/project/fixtures.json')
    assert.equal(reread.values.allowFixtureScripts, true)
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('fixturesToken 注入 MOM_TOKEN（fixture 模板的 {{env.MOM_TOKEN}}）', async () => {
  const { starts } = await generateAndTrace({ overrides: { fixturesToken: 'explicit-fixture-token' } })
  assert.equal(starts[0].fixtureToken, 'explicit-fixture-token')
})

test('没有 fixture 账号也没有 fixturesToken 时不注入 MOM_TOKEN', async () => {
  const { starts } = await generateAndTrace()
  assert.equal(starts[0].fixtureToken, '')
})

test('settings 读写 fixturesUsername / fixturesOrgId，密码只报存在不回落值', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-fixtures-auth-'))
  const harness = await createHarness({
    plugins: [
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: { workspaceDir: dir, outlinesDir: path.join(dir, 'outlines') },
      },
    ],
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  try {
    const initial = await fetch(`${http.baseUrl}/api/plugins/${ID}/settings`).then((response) =>
      response.json(),
    )
    // fixture 账号默认空（未配置即无默认账号）；密码没有任何默认值。
    assert.equal(initial.values.fixturesUsername, '')
    assert.equal(initial.values.fixturesOrgId, '')
    assert.equal(initial.hasSecret.fixturesPassword, false)
    assert.ok(!('fixturesPassword' in initial.values))

    const saved = await fetch(`${http.baseUrl}/api/plugins/${ID}/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fixturesUsername: 'fixture-user',
        fixturesOrgId: 'org-1',
        fixturesPassword: 'fixture-pass',
      }),
    }).then((response) => response.json())
    assert.equal(saved.values.fixturesUsername, 'fixture-user')
    assert.equal(saved.values.fixturesOrgId, 'org-1')
    assert.equal(saved.hasSecret.fixturesPassword, true)
    assert.ok(!JSON.stringify(saved).includes('fixture-pass'))
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})
