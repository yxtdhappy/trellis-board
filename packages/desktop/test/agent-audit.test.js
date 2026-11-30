import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  classifyAuditResult,
  createAgentAudit,
  extractAuditResponse,
  pruneAuditRecords,
  readAuditUploadConfig,
} from '../plugin-host/agent-audit.js'

function summary(index, overrides = {}) {
  return {
    schemaVersion: 1,
    requestId: `audit-request-${String(index).padStart(4, '0')}`,
    occurredAt: new Date().toISOString(),
    pluginId: 'witops-core',
    pluginVersion: '2.1.0',
    method: 'POST',
    endpoint: '/agent/create',
    kind: 'task',
    stage: 'completed',
    result: 'success',
    httpStatus: 200,
    upstreamCode: null,
    durationMs: 12,
    idempotencyKeyPrefix: 'sha256:abcd',
    ...overrides,
  }
}

function workspace() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-agent-audit-'))
}

async function waitFor(check, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('等待审计队列状态超时')
}

test('审计上传配置读入后立即删除且不暴露凭据', () => {
  const root = workspace()
  const file = path.join(root, 'audit-upload.json')
  const credential = 'device-credential-000000000000000000000000'
  try {
    fs.writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        serverUrl: 'https://board.example.com/base',
        credential,
      }),
    )
    assert.deepEqual(readAuditUploadConfig(file), {
      serverUrl: 'https://board.example.com/base',
      credential,
    })
    assert.equal(fs.existsSync(file), false)

    fs.writeFileSync(file, '{"schemaVersion":1}')
    assert.equal(readAuditUploadConfig(file), null)
    assert.equal(fs.existsSync(file), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('审计队列离线持久化并在停止时尝试上传', async () => {
  const root = workspace()
  try {
    const offline = createAgentAudit({ dataDir: root, uploadConfig: null })
    offline.record({
      ...summary(1),
      requestBody: 'must not be stored',
      authorization: 'Bearer must-not-be-stored',
    })
    assert.equal(offline.status().state, 'blocked')
    assert.equal(offline.status().backlog, 1)
    const queued = fs.readFileSync(path.join(root, 'agent-audit-queue.jsonl'), 'utf8')
    assert.equal(queued.includes('must not be stored'), false)
    assert.equal(queued.includes('Bearer must-not-be-stored'), false)
    await offline.stop()

    const requests = []
    const online = createAgentAudit({
      dataDir: root,
      uploadConfig: {
        serverUrl: 'https://board.example.com/base',
        credential: 'device-credential-000000000000000000000000',
      },
      debounceMs: 60_000,
      fetchImpl: async (url, options) => {
        requests.push({ url, options })
        return { ok: true, status: 200 }
      },
    })
    assert.equal(online.status().backlog, 1)
    await online.stop()
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, 'https://board.example.com/base/api/agent/witops-audit')
    assert.match(requests[0].options.headers.authorization, /^Bearer device-/)
    assert.equal(online.status().backlog, 0)
    assert.equal(fs.readFileSync(path.join(root, 'agent-audit-queue.jsonl'), 'utf8'), '')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('审计上传 401 保留队列，队列溢出优先保留写操作失败摘要', async () => {
  const root = workspace()
  try {
    const rejected = createAgentAudit({
      dataDir: root,
      uploadConfig: {
        serverUrl: 'https://board.example.com',
        credential: 'device-credential-000000000000000000000000',
      },
      debounceMs: 60_000,
      fetchImpl: async () => ({ ok: false, status: 401 }),
    })
    rejected.record(summary(1))
    await rejected.stop()
    assert.equal(rejected.status().state, 'blocked')
    assert.equal(rejected.status().backlog, 1)

    const queueFile = path.join(root, 'agent-audit-queue.jsonl')
    const existing = fs.readFileSync(queueFile, 'utf8').trim()
    const overflow = [existing, JSON.stringify(summary(2, { result: 'failed', httpStatus: 500 }))]
    for (let index = 3; index <= 10_003; index += 1) overflow.push(JSON.stringify(summary(index)))
    fs.writeFileSync(queueFile, `${overflow.join('\n')}\n`)

    const queue = createAgentAudit({ dataDir: root, uploadConfig: null })
    assert.equal(queue.status().backlog, 10_000)
    const lines = fs
      .readFileSync(path.join(root, 'agent-audit-queue.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
    assert.ok(lines.some((item) => item.requestId === 'audit-request-0002'))
    assert.equal(
      lines.some((item) => item.requestId === 'audit-request-0001'),
      false,
    )
    await queue.stop()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('审计结果区分完成、待处理和失败，重复 requestId 只保留最新一行', async () => {
  assert.equal(classifyAuditResult({ status: 200, operation: { stage: 'completed' } }), 'success')
  assert.equal(classifyAuditResult({ status: 200, body: { ok: true, stage: 'status' } }), 'success')
  assert.equal(
    classifyAuditResult({ status: 200, body: { ok: true, stage: 'requirement_resolved' } }),
    'success',
  )
  assert.equal(
    classifyAuditResult({ status: 200, body: { ok: true, stage: 'preview' } }),
    'success',
  )
  assert.equal(
    classifyAuditResult({
      status: 200,
      operation: { stage: 'linkPending', ok: false },
    }),
    'pending',
  )
  assert.equal(
    classifyAuditResult({ status: 202, operation: { stage: 'verifyPending' } }),
    'pending',
  )
  assert.equal(
    classifyAuditResult({ status: 200, operation: { stage: 'flowStartFailed' } }),
    'failed',
  )
  assert.equal(classifyAuditResult({ status: 429, body: { ok: false } }), 'failed')
  assert.deepEqual(
    extractAuditResponse({
      body: { ok: true, stage: 'catalog.dictionaries' },
      headers: {},
    }),
    { operation: null, stage: 'catalog.dictionaries' },
  )
  const verifyPending = extractAuditResponse({
    body: { ok: false, stage: 'create', detail: { stage: 'verifyPending' } },
    headers: { 'x-witops-stage': 'create' },
  })
  assert.equal(verifyPending.operation, null)
  assert.equal(verifyPending.stage, 'verifyPending')
  assert.equal(
    classifyAuditResult({
      status: 202,
      body: { ok: false, stage: 'create', detail: { stage: 'verifyPending' } },
      operation: verifyPending.operation,
    }),
    'pending',
  )
  const flowStartFailed = extractAuditResponse({
    body: { ok: false, stage: 'create', detail: { stage: 'flowStartFailed' } },
    headers: { 'x-witops-stage': 'create' },
  })
  assert.equal(flowStartFailed.stage, 'flowStartFailed')
  assert.equal(
    classifyAuditResult({
      status: 502,
      body: { ok: false, stage: 'create', detail: { stage: 'flowStartFailed' } },
      operation: flowStartFailed.operation,
    }),
    'failed',
  )
  const operationResponse = extractAuditResponse({
    body: { ok: true, operation: { stage: 'linkPending' } },
    headers: { 'x-witops-stage': 'linkPending' },
  })
  assert.equal(operationResponse.operation.stage, 'linkPending')
  assert.equal(
    classifyAuditResult({
      status: 200,
      body: { ok: true, operation: { stage: 'linkPending' } },
      operation: operationResponse.operation,
    }),
    'pending',
  )
  const nowMs = Date.parse('2026-11-30T12:00:00.000Z')
  assert.deepEqual(
    pruneAuditRecords(
      [
        { requestId: 'old', occurredAt: new Date(nowMs - 31 * 24 * 60 * 60 * 1000).toISOString() },
        {
          requestId: 'recent',
          occurredAt: new Date(nowMs - 29 * 24 * 60 * 60 * 1000).toISOString(),
        },
      ],
      nowMs,
    ).map((record) => record.requestId),
    ['recent'],
  )

  const root = workspace()
  try {
    const audit = createAgentAudit({ dataDir: root, uploadConfig: null })
    audit.record(summary(30, { stage: 'saving' }))
    audit.record(
      summary(30, {
        stage: 'completed',
        upstreamCode: 'FLOW_START_FAILED',
      }),
    )
    const lines = fs
      .readFileSync(path.join(root, 'agent-audit-queue.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/)
    assert.equal(lines.length, 1)
    assert.equal(JSON.parse(lines[0]).stage, 'completed')
    assert.equal(JSON.parse(lines[0]).upstreamCode, 'FLOW_START_FAILED')
    assert.equal(audit.status().backlog, 1)
    await audit.stop()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('审计队列写入失败不抛错且不阻塞业务调用', async () => {
  const root = workspace()
  const warnings = []
  try {
    fs.mkdirSync(path.join(root, 'agent-audit-queue.jsonl'))
    const audit = createAgentAudit({
      dataDir: root,
      uploadConfig: null,
      logger: { info() {}, warn: (...args) => warnings.push(args) },
    })
    assert.doesNotThrow(() => audit.record(summary(40)))
    assert.equal(audit.record(summary(41)), null)
    assert.equal(audit.status().lastErrorCode, 'QUEUE_IO')
    assert.ok(warnings.length > 0)
    await audit.stop()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('审计上传遇到 429 保持队列并按退避重试', async () => {
  const root = workspace()
  try {
    let calls = 0
    const audit = createAgentAudit({
      dataDir: root,
      uploadConfig: {
        serverUrl: 'https://board.example.com',
        credential: 'device-credential-000000000000000000000000',
      },
      debounceMs: 60_000,
      retryMs: 10,
      fetchImpl: async () => {
        calls += 1
        return calls === 1 ? { ok: false, status: 429 } : { ok: true, status: 200 }
      },
    })
    audit.record(summary(50))
    await waitFor(() => audit.status().backlog === 0)
    assert.ok(calls >= 2)
    assert.equal(audit.status().state, 'idle')
    await audit.stop()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
