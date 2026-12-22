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
import { canonicalEnv } from '../server/services/scenario.js'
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

test('canonicalEnv：空 pack 关闭 canonical 并钉到 core，非空 pack 显式启用', () => {
  assert.deepEqual(canonicalEnv(), { MOM_CANONICAL_HELPERS: 'none', MOM_CANONICAL_PACK: 'core' })
  assert.deepEqual(canonicalEnv(''), { MOM_CANONICAL_HELPERS: 'none', MOM_CANONICAL_PACK: 'core' })
  assert.deepEqual(canonicalEnv('   '), { MOM_CANONICAL_HELPERS: 'none', MOM_CANONICAL_PACK: 'core' })

  // 宿主继承的示例应用 pack 不能被空配置带进生成 env；否则 HELPERS=none 仍会应用 pack 文案改写。
  const inherited = { MOM_CANONICAL_PACK: 'sample-app' }
  Object.assign(inherited, canonicalEnv(''))
  assert.equal(inherited.MOM_CANONICAL_PACK, 'core')

  assert.deepEqual(canonicalEnv('sample-app'), {
    MOM_CANONICAL_PACK: 'sample-app',
    MOM_CANONICAL_HELPERS: 'canonical',
  })

  // 宿主 env 里继承的 HELPERS=none 必须被非空 pack 覆盖（不静默回退）。
  const env = { MOM_CANONICAL_HELPERS: 'none' }
  Object.assign(env, canonicalEnv('sample-app'))
  assert.equal(env.MOM_CANONICAL_HELPERS, 'canonical')
  assert.equal(env.MOM_CANONICAL_PACK, 'sample-app')
})

test('canonicalPack 默认空，保存 sample-app 后 /settings 读回同一值', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-canonical-'))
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

    const initial = await fetch(`${http.baseUrl}/api/plugins/${ID}/settings`).then((response) =>
      response.json(),
    )
    assert.equal(initial.values.canonicalPack, '')

    const response = await fetch(`${http.baseUrl}/api/plugins/${ID}/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ canonicalPack: 'sample-app' }),
    })
    assert.equal(response.status, 200)
    const saved = await response.json()
    assert.equal(saved.values.canonicalPack, 'sample-app')

    const readBack = await fetch(`${http.baseUrl}/api/plugins/${ID}/settings`).then((res) =>
      res.json(),
    )
    assert.equal(readBack.values.canonicalPack, 'sample-app')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

function readTrace(workDir) {
  try {
    return fs
      .readFileSync(path.join(workDir, 'trace.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  } catch {
    return []
  }
}

async function waitRunStatus(baseUrl, id, states, timeoutMs = 20_000) {
  let latest = null
  const reached = await waitFor(
    async () => {
      const { run } = await fetch(`${baseUrl}/api/plugins/${ID}/run?id=${id}`).then((response) =>
        response.json(),
      )
      latest = run
      return states.includes(run?.status)
    },
    { timeoutMs, intervalMs: 50 },
  )
  assert.ok(reached, `运行 ${id} 未到 ${states}: ${JSON.stringify(latest)}`)
  return latest
}

/**
 * 真正跑一次生成（假 CLI 落到 trace.jsonl），返回假 CLI 记录的 `start` 事件。
 * `settings` 走面板保存链路（POST /settings），`hostEnv` 模拟宿主进程继承的环境变量。
 */
async function generateAndTrace({ overrides = {}, settings = null, hostEnv = null } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-canonical-spawn-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir)
  const savedEnv = {}
  for (const [name, value] of Object.entries(hostEnv || {})) {
    savedEnv[name] = process.env[name]
    process.env[name] = value
  }
  const harness = await createHarness({
    plugins: [
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: appConfig({ dir, fake, ...tree, overrides }),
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
    const starts = readTrace(fake.workDir).filter((item) => item.event === 'start')
    assert.ok(starts.length >= 1, '假 CLI 未收到 spawn')
    return starts
  } finally {
    await http.close()
    await harness.cleanup()
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(dir, { recursive: true, force: true })
  }
}

test('默认配置：真实 spawn 的 CLI env 是 core/none（canonical 关闭）', async () => {
  const [start] = await generateAndTrace()
  assert.equal(start.command, 'pipeline')
  assert.equal(start.canonicalPack, 'core')
  assert.equal(start.canonicalHelpers, 'none')
})

test('设置 canonicalPack=sample-app 后：真实 spawn 的 CLI env 是 sample-app/canonical', async () => {
  const [start] = await generateAndTrace({ settings: { canonicalPack: 'sample-app' } })
  assert.equal(start.command, 'pipeline')
  assert.equal(start.canonicalPack, 'sample-app')
  assert.equal(start.canonicalHelpers, 'canonical')
})

test('宿主继承 MOM_CANONICAL_PACK=sample-app + 默认配置：spawn 仍钉到 core/none', async () => {
  const [start] = await generateAndTrace({
    hostEnv: { MOM_CANONICAL_PACK: 'sample-app', MOM_CANONICAL_HELPERS: 'canonical' },
  })
  assert.equal(start.command, 'pipeline')
  assert.equal(start.canonicalPack, 'core')
  assert.equal(start.canonicalHelpers, 'none')
})

// 大纲生成（outline）与 pipeline 共用同一个 spawn env 规则：空配置钉 core/none，
// 配置 canonicalPack 后显式启用；不能因为 outlineEnv 自己设 HELPERS=none 就漏掉 PACK 钉死。
test('大纲生成 spawn 的 canonical env：默认 core/none，设置 sample-app 后 sample-app/canonical', async () => {
  for (const scenario of [
    { settings: null, pack: 'core', helpers: 'none' },
    { settings: { canonicalPack: 'sample-app' }, pack: 'sample-app', helpers: 'canonical' },
  ]) {
    const dir = await mkdtemp(path.join(tmpdir(), 'scenario-canonical-outline-'))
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
      if (scenario.settings) {
        const response = await fetch(`${http.baseUrl}/api/plugins/${ID}/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(scenario.settings),
        })
        assert.equal(response.status, 200)
      }
      const response = await fetch(`${http.baseUrl}/api/plugins/${ID}/outlines/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: '大纲 env', wait: true }),
      })
      assert.equal(response.status, 200)
      const starts = readTrace(fake.workDir).filter(
        (item) => item.event === 'start' && item.command === 'outline',
      )
      assert.equal(starts.length, 1)
      assert.equal(starts[0].canonicalPack, scenario.pack)
      assert.equal(starts[0].canonicalHelpers, scenario.helpers)
    } finally {
      await http.close()
      await harness.cleanup()
      await rm(dir, { recursive: true, force: true })
    }
  }
})
