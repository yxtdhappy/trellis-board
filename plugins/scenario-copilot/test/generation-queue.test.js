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
  RATE_LIMITED,
  backoffDelay,
  classifyGenerationError,
  createGenerationQueue,
  parseRetryAfter,
} from '../server/services/generation-queue.js'
import { appConfig, writeAppTree, writeFakeScenario } from './fixtures/app-fixtures.js'

const ID = 'scenario-copilot'
const MODULE = fileURLToPath(new URL('../index.js', import.meta.url))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const flush = () => sleep(0)

function deferred() {
  let resolve
  let reject
  const promise = new Promise((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

test('429 分类、retry-after 与指数退避', () => {
  assert.equal(classifyGenerationError('LLM request failed (HTTP 429): rate limit'), RATE_LIMITED)
  assert.equal(classifyGenerationError('Too Many Requests'), RATE_LIMITED)
  assert.equal(classifyGenerationError('request timed out'), 'TIMEOUT')
  assert.equal(classifyGenerationError('HTTP 500 upstream'), 'LLM_ERROR')
  assert.equal(classifyGenerationError(''), 'UNKNOWN')
  assert.equal(classifyGenerationError('boom'), 'UNKNOWN')

  assert.equal(parseRetryAfter('retry_after: 18000'), 18_000)
  assert.equal(parseRetryAfter('retrying in 2s'), 2_000)
  assert.equal(parseRetryAfter('retrying in 300ms'), 300)
  assert.equal(parseRetryAfter('nothing'), 0)

  const random = () => 0.5
  assert.equal(backoffDelay(1, { baseMs: 5000, random }), 5000)
  assert.equal(backoffDelay(2, { baseMs: 5000, random }), 10_000)
  assert.equal(backoffDelay(6, { baseMs: 5000, maxMs: 60_000, random }), 60_000)
  assert.equal(backoffDelay(3, { baseMs: 100, maxMs: 250, random }), 250)
})

test('并发 1 + FIFO：排队位置、取消排队任务、完成后自动出队', async () => {
  const gate = deferred()
  const started = []
  const queue = createGenerationQueue({
    concurrency: 1,
    onEvent: (event, entry) => {
      if (event === 'started') started.push(entry.id)
    },
  })
  queue.enqueue({ id: 'a', kind: 'pipeline', start: () => gate.promise })
  queue.enqueue({ id: 'b', kind: 'pipeline', start: async () => 'b' })
  queue.enqueue({ id: 'c', kind: 'pipeline', start: async () => 'c' })

  let snapshot = queue.snapshot()
  assert.equal(snapshot.concurrency, 1)
  assert.deepEqual(
    snapshot.running.map((entry) => entry.id),
    ['a'],
  )
  assert.deepEqual(
    snapshot.queued.map((entry) => [entry.id, entry.position]),
    [
      ['b', 1],
      ['c', 2],
    ],
  )

  assert.equal(queue.cancel('b'), true)
  snapshot = queue.snapshot()
  assert.deepEqual(
    snapshot.queued.map((entry) => [entry.id, entry.position]),
    [['c', 1]],
  )

  gate.resolve('a')
  assert.ok(await waitFor(() => queue.snapshot().running.length === 0, { timeoutMs: 2000 }))
  assert.deepEqual(started, ['a', 'c'])
  assert.deepEqual(queue.snapshot().queued, [])
})

test('提升并发会立刻启动排队任务', async () => {
  const gates = [deferred(), deferred()]
  const started = []
  const queue = createGenerationQueue({
    concurrency: 1,
    onEvent: (event, entry) => {
      if (event === 'started') started.push(entry.id)
    },
  })
  queue.enqueue({ id: 'a', start: () => gates[0].promise })
  queue.enqueue({ id: 'b', start: () => gates[1].promise })
  assert.deepEqual(started, ['a'])
  queue.setConcurrency(2)
  assert.deepEqual(started, ['a', 'b'])
  gates[0].resolve()
  gates[1].resolve()
  assert.ok(await waitFor(() => queue.snapshot().running.length === 0, { timeoutMs: 2000 }))
})

test('429 退避后重新排队并成功；重试耗尽落 failed', async () => {
  const events = []
  const queue = createGenerationQueue({
    concurrency: 1,
    attempts: 1,
    baseMs: 20,
    maxMs: 40,
    random: () => 0.5,
    onEvent: (event, entry) => events.push([event, entry.id, entry.attempt]),
  })
  let calls = 0
  queue.enqueue({
    id: 'retry',
    start: async () => {
      calls += 1
      if (calls === 1) throw new Error('LLM request failed (HTTP 429): rate limit')
      return 'ok'
    },
  })
  assert.ok(
    await waitFor(() => queue.snapshot().retrying.some((entry) => entry.id === 'retry'), {
      timeoutMs: 2000,
    }),
  )
  const retrying = queue.snapshot().retrying[0]
  assert.equal(retrying.attempt, 1)
  assert.equal(retrying.maxAttempts, 2)
  assert.equal(retrying.errorCode, RATE_LIMITED)
  assert.ok(retrying.nextRetryAt)
  assert.ok(await waitFor(() => calls === 2, { timeoutMs: 2000 }))
  assert.ok(await waitFor(() => queue.snapshot().running.length === 0, { timeoutMs: 2000 }))
  assert.ok(
    events.some(([event, id, attempt]) => event === 'done' && id === 'retry' && attempt === 2),
  )

  const exhaustedEvents = []
  const exhausted = createGenerationQueue({
    concurrency: 1,
    attempts: 0,
    baseMs: 20,
    maxMs: 40,
    random: () => 0.5,
    onEvent: (event, entry) =>
      exhaustedEvents.push([event, entry.errorCode, entry.error].filter(Boolean)),
  })
  let failures = 0
  exhausted.enqueue({
    id: 'dead',
    start: async () => {
      failures += 1
      throw new Error('LLM request failed (HTTP 429): rate limit')
    },
  })
  assert.ok(
    await waitFor(() => exhaustedEvents.some(([event]) => event === 'failed'), { timeoutMs: 2000 }),
  )
  assert.equal(failures, 1)
  assert.ok(exhaustedEvents.some(([event, code]) => event === 'failed' && code === RATE_LIMITED))
  assert.deepEqual(exhausted.snapshot().running, [])
  assert.deepEqual(exhausted.snapshot().queued, [])
  assert.deepEqual(exhausted.snapshot().retrying, [])
})

test('dispose 取消排队/重试任务并拒绝新任务', async () => {
  const cancelled = []
  const queue = createGenerationQueue({
    concurrency: 1,
    onEvent: (event, entry) => {
      if (event === 'cancelled') cancelled.push(entry.id)
    },
  })
  queue.enqueue({ id: 'running', start: () => deferred().promise })
  queue.enqueue({ id: 'waiting', start: async () => 'waiting' })
  queue.dispose()
  assert.deepEqual(cancelled, ['waiting'])
  assert.deepEqual(queue.snapshot().queued, [])
  assert.throws(() => queue.enqueue({ id: 'later', start: async () => 'x' }), /已停止/)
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

async function readTrace(dir) {
  try {
    const text = fs.readFileSync(path.join(dir, 'trace.jsonl'), 'utf8')
    return text
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  } catch {
    return []
  }
}

async function waitJob(baseUrl, id, states, timeoutMs = 15_000) {
  let latest = null
  const reached = await waitFor(
    async () => {
      const { body } = await getJson(baseUrl, `/outlines/generate?id=${id}`)
      latest = body
      return states.includes(body.state)
    },
    { timeoutMs, intervalMs: 50 },
  )
  assert.ok(reached, `大纲任务 ${id} 未到 ${states}: ${JSON.stringify(latest)}`)
  return latest
}

async function waitRun(baseUrl, id, states, timeoutMs = 15_000) {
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

test('大纲任务与 pipeline 共用同一信号量：第二个任务排队且峰值并发 1', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-queue-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir, { sleepMs: 600 })
  const { harness, http } = await startPlugin(appConfig({ dir, fake, ...tree }))
  try {
    const first = await postJson(http.baseUrl, '/outlines/generate', { title: '队列任务一' })
    assert.equal(first.status, 202)
    const second = await postJson(http.baseUrl, '/outlines/generate', { title: '队列任务二' })
    assert.equal(second.status, 202)
    assert.equal(second.body.state, 'queued')
    assert.equal(second.body.queuePosition, 1)

    const queue = await getJson(http.baseUrl, '/queue')
    assert.equal(queue.body.concurrency, 1)
    assert.deepEqual(
      queue.body.running.map((entry) => entry.kind),
      ['outline'],
    )
    assert.deepEqual(
      queue.body.queued.map((entry) => [entry.kind, entry.position]),
      [['outline', 1]],
    )

    const run = await postJson(http.baseUrl, '/runs', {
      requirementId: '101',
      title: '需求 101',
      outline: 'outline-a.md',
      targetUrl: 'https://app.example.test/#/',
      noRun: true,
    })
    assert.equal(run.status, 202)
    assert.equal(run.body.run.status, 'queued')
    assert.equal(run.body.run.queue.position, 2)

    const shared = await getJson(http.baseUrl, '/queue')
    assert.deepEqual(
      shared.body.running.map((entry) => entry.kind),
      ['outline'],
    )
    assert.deepEqual(
      shared.body.queued.map((entry) => [entry.kind, entry.position]),
      [
        ['outline', 1],
        ['pipeline', 2],
      ],
    )

    await waitJob(http.baseUrl, first.body.id, ['done'], 20_000)
    await waitJob(http.baseUrl, second.body.id, ['done'], 20_000)
    await waitRun(http.baseUrl, run.body.run.id, ['experimental'], 20_000)
    const peak = Number(fs.readFileSync(path.join(fake.workDir, 'peak'), 'utf8'))
    assert.equal(peak, 1, '大纲与 pipeline 不应同时启动（共用并发 1）')
    const finalQueue = await getJson(http.baseUrl, '/queue')
    assert.deepEqual(finalQueue.body.running, [])
    assert.deepEqual(finalQueue.body.queued, [])
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('大纲生成 429：先 retrying（GET /queue 可见），退避后复用同一任务成功', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-queue-retry-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir, { llm: '429-once' })
  const { harness, http } = await startPlugin(appConfig({ dir, fake, ...tree }))
  try {
    const started = await postJson(http.baseUrl, '/outlines/generate', { title: '限流大纲' })
    assert.equal(started.status, 202)

    assert.ok(
      await waitFor(
        async () => (await getJson(http.baseUrl, '/queue')).body.retrying.length === 1,
        { timeoutMs: 5000, intervalMs: 25 },
      ),
      '限流后应进入 retrying',
    )
    const retrying = (await getJson(http.baseUrl, '/queue')).body.retrying[0]
    assert.equal(retrying.kind, 'outline')
    assert.equal(retrying.attempt, 1)
    assert.equal(retrying.maxAttempts, 4)
    assert.equal(retrying.errorCode, RATE_LIMITED)
    assert.ok(retrying.nextRetryAt)

    const inRetry = await getJson(
      http.baseUrl,
      `/outlines/generate?id=${encodeURIComponent(started.body.id)}`,
    )
    assert.equal(inRetry.body.state, 'retrying')
    assert.equal(inRetry.body.attempt, 1)

    const done = await waitJob(http.baseUrl, started.body.id, ['done'], 20_000)
    assert.equal(done.attempt, 2)
    assert.match(done.result.content, /假大纲/)
    const trace = await readTrace(fake.workDir)
    assert.equal(trace.filter((item) => item.event === 'start').length, 2)
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('大纲生成 429 重试耗尽：任务 failed 且 errorCode=RATE_LIMITED', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-queue-dead-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir, { llm: '429-twice' })
  const { harness, http } = await startPlugin(
    appConfig({
      dir,
      fake,
      ...tree,
      overrides: { generationRetryAttempts: 1, generationRetryBaseMs: 1000 },
    }),
  )
  try {
    const started = await postJson(http.baseUrl, '/outlines/generate', { title: '必然限流' })
    const failed = await waitJob(http.baseUrl, started.body.id, ['failed'], 20_000)
    assert.equal(failed.errorCode, RATE_LIMITED)
    assert.equal(failed.attempt, 2)
    assert.equal(failed.maxAttempts, 2)
    assert.match(failed.error, /429/)
    const queue = await getJson(http.baseUrl, '/queue')
    assert.deepEqual(queue.body.retrying, [])
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('pipeline 429：执行未开始时排队重试，复用同一 testVersion 并带 --resume', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-queue-pipeline-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir, { llm: '429-once' })
  const { harness, http } = await startPlugin(
    appConfig({
      dir,
      fake,
      ...tree,
      overrides: { generationRetryAttempts: 2, generationRetryBaseMs: 1000 },
    }),
  )
  try {
    const created = await postJson(http.baseUrl, '/runs', {
      requirementId: '101',
      title: '需求 101',
      outline: 'outline-a.md',
      targetUrl: 'https://app.example.test/#/',
      noRun: true,
    })
    assert.equal(created.status, 202)
    const id = created.body.run.id
    const version = created.body.run.testVersion
    assert.ok(['queued', 'running'].includes(created.body.run.status), created.body.run.status)

    let retrying = null
    assert.ok(
      await waitFor(
        async () => {
          const { body } = await getJson(http.baseUrl, `/run?id=${id}`)
          retrying = body.run
          return body.run.status === 'retrying'
        },
        { timeoutMs: 5000, intervalMs: 25 },
      ),
      `pipeline 429 后应 retrying: ${JSON.stringify(retrying)}`,
    )
    assert.equal(retrying.queue.attempt, 1)
    assert.equal(retrying.queue.maxAttempts, 3)
    assert.equal(retrying.queue.errorCode, RATE_LIMITED)

    const final = await waitRun(http.baseUrl, id, ['experimental', 'failed'], 20_000)
    assert.equal(final.status, 'experimental')
    assert.equal(final.testVersion, version)
    assert.equal(final.quality.executionFailed, false)
    const trace = await readTrace(fake.workDir)
    const starts = trace.filter((item) => item.event === 'start')
    assert.equal(starts.length, 2)
    assert.ok(starts[1].args.includes('--resume'), '第二次尝试必须优先复用 chunk cache')
    assert.ok(starts.every((item) => item.args.includes('--no-run')))
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('实例重启：running 收尾为中断，queued/retrying 收尾为排队已取消', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-queue-restart-'))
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
    start: false,
  })
  const base = {
    kind: 'generated',
    outline: 'outline-a.md',
    testVersion: 'v1',
    startedAt: '2026-12-10T07:00:00.000Z',
    finishedAt: null,
    exitCode: null,
    logs: '',
  }
  harness.store.setState(ID, 'runs', [
    { ...base, id: 'sc-restart-running', status: 'running' },
    {
      ...base,
      id: 'sc-restart-queued',
      status: 'queued',
      queue: { state: 'queued', position: 1, attempt: 0, maxAttempts: 3 },
    },
    {
      ...base,
      id: 'sc-restart-retrying',
      status: 'retrying',
      queue: { state: 'retrying', position: 0, attempt: 1, maxAttempts: 3 },
    },
  ])
  await harness.runtime.start()
  const http = await startHttpServer(harness.runtime)
  try {
    const state = harness.supervisor.plugins.get(ID)
    assert.equal(state.status, 'running', `${ID} 未运行: ${state.lastError}`)
    const history = await getJson(http.baseUrl, '/history')
    const byId = new Map(history.body.runs.map((run) => [run.id, run]))
    assert.equal(byId.get('sc-restart-running').status, 'failed')
    assert.match(byId.get('sc-restart-running').error, /实例重启，运行已中断/)
    assert.equal(byId.get('sc-restart-queued').status, 'failed')
    assert.match(byId.get('sc-restart-queued').error, /实例重启，排队任务已取消/)
    assert.equal(byId.get('sc-restart-queued').queue, null)
    assert.equal(byId.get('sc-restart-retrying').status, 'failed')
    assert.match(byId.get('sc-restart-retrying').error, /实例重启，排队任务已取消/)
    const queue = await getJson(http.baseUrl, '/queue')
    assert.deepEqual(queue.body, { concurrency: 1, running: [], queued: [], retrying: [] })
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('排队中的 pipeline 可取消：不落 failed，也不再 spawn 进程', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-queue-cancel-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir, { sleepMs: 500 })
  const { harness, http } = await startPlugin(appConfig({ dir, fake, ...tree }))
  try {
    const body = {
      requirementId: '101',
      title: '需求 101',
      outline: 'outline-a.md',
      targetUrl: 'https://app.example.test/#/',
      noRun: true,
    }
    const first = await postJson(http.baseUrl, '/runs', body)
    const second = await postJson(http.baseUrl, '/runs', body)
    assert.equal(second.body.run.status, 'queued')

    const cancelled = await postJson(http.baseUrl, '/cancel', { id: second.body.run.id })
    assert.equal(cancelled.status, 200)
    const cancelledRun = await getJson(http.baseUrl, `/run?id=${second.body.run.id}`)
    assert.equal(cancelledRun.body.run.status, 'cancelled')
    assert.equal(cancelledRun.body.run.exitCode, null)

    await waitRun(http.baseUrl, first.body.run.id, ['experimental'], 20_000)
    const starts = (await readTrace(fake.workDir)).filter((item) => item.event === 'start')
    assert.equal(starts.length, 1, '被取消的排队任务不应启动子进程')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})
