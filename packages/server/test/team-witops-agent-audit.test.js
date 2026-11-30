import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { appendAuditEvent } from '../team/audit.js'
import { createUser } from '../team/auth.js'
import { createTeamRuntime } from '../team/http.js'
import {
  cleanupWitopsAgentAudit,
  WITOPS_AGENT_AUDIT_RETENTION_MS,
} from '../team/witops-agent-audit-retention.js'
import { WITOPS_AGENT_AUDIT_ACTION } from '../team/witops-agent-audit.js'
import { openDatabase } from '../database.js'

const PUBLIC_ORIGIN = 'http://127.0.0.1:4317'
const HOST = '127.0.0.1:4317'
const PASSWORD = 'Audit-Password-123'
const LOGGER = { info() {}, warn() {}, error() {} }

function request(
  runtime,
  pathname,
  { method = 'GET', body = null, cookie = null, agentCredential = null } = {},
) {
  const payload = body == null ? null : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const headers = { host: HOST }
    if (payload != null) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = Buffer.byteLength(payload)
    }
    if (method !== 'GET') headers.origin = PUBLIC_ORIGIN
    if (cookie) headers.cookie = cookie
    if (agentCredential) headers.authorization = `Bearer ${agentCredential}`
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: runtime.address().port,
        path: pathname,
        method,
        headers,
      },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let parsed = null
          try {
            parsed = text ? JSON.parse(text) : null
          } catch {
            parsed = text
          }
          resolve({ status: response.statusCode, headers: response.headers, body: parsed })
        })
      },
    )
    req.on('error', reject)
    if (payload != null) req.write(payload)
    req.end()
  })
}

function record(requestId, overrides = {}) {
  return {
    schemaVersion: 1,
    requestId,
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
    requirementCode: 'R37097',
    workitemCode: 'T12345',
    durationMs: 123,
    idempotencyKeyPrefix: 'sha256:abcd',
    ...overrides,
  }
}

test('WitOps Agent 审计接口使用设备身份、幂等落库并复用管理员查询', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-witops-audit-'))
  const dataDir = path.join(root, 'data')
  const runtime = await createTeamRuntime({
    config: {
      mode: 'team',
      bindHost: '127.0.0.1',
      port: 0,
      publicUrl: new URL(PUBLIC_ORIGIN),
      publicOrigin: PUBLIC_ORIGIN,
      sessionTtlMs: 12 * 60 * 60 * 1000,
      agentStaleMs: 60_000,
      cookieSecure: false,
      trustProxy: false,
      allowLocalGitRemotes: false,
    },
    databaseFile: path.join(dataDir, 'board.sqlite'),
    dataDir,
    logger: LOGGER,
    requireAdmin: false,
    enablePolling: false,
  })
  await runtime.start()
  t.after(async () => {
    await runtime.stop()
    fs.rmSync(root, { recursive: true, force: true })
  })

  const now = new Date().toISOString()
  runtime.db
    .prepare(`
      INSERT INTO team(id, name, slug, status, created_at, updated_at)
      VALUES ('team-1', '审计团队', 'audit-team', 'active', ?, ?)
    `)
    .run(now, now)
  const user = await createUser(runtime.db, {
    username: 'audit-admin',
    displayName: '审计管理员',
    password: PASSWORD,
    systemAdmin: true,
    mustChangePassword: false,
  })
  runtime.db
    .prepare(`
      INSERT INTO team_member(team_id, user_id, role, created_at, updated_at)
      VALUES ('team-1', ?, 'admin', ?, ?)
    `)
    .run(user.id, now, now)
  const actor = runtime.services.taskSpaces.actorContext(user.id)
  const pairing = runtime.services.agentService.createPairingCode(actor, { teamId: 'team-1' })
  const enrolled = runtime.services.agentService.enroll(
    {
      protocolVersion: 3,
      agentVersion: '0.1.0',
      platform: 'win32',
      deviceName: '审计设备',
      pairingCode: pairing.pairingCode,
    },
    { ip: 'audit' },
  )

  const unauthorized = await request(runtime, '/api/agent/witops-audit', {
    method: 'POST',
    agentCredential: 'x'.repeat(40),
    body: { records: [record('audit-unauthorized-1')] },
  })
  assert.equal(unauthorized.status, 401)

  const requestId = 'audit-request-0001'
  const body = {
    actorUserId: 'forged-user',
    records: [
      {
        ...record(requestId),
        userId: 'forged-user',
        requestBody: 'must not be stored',
        attachment: 'secret.txt',
      },
    ],
  }
  const uploaded = await request(runtime, '/api/agent/witops-audit', {
    method: 'POST',
    agentCredential: enrolled.credential,
    body,
  })
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body))
  assert.deepEqual(uploaded.body, { accepted: 1, duplicates: [] })

  const duplicate = await request(runtime, '/api/agent/witops-audit', {
    method: 'POST',
    agentCredential: enrolled.credential,
    body,
  })
  assert.equal(duplicate.status, 200)
  assert.deepEqual(duplicate.body, { accepted: 0, duplicates: [requestId] })

  const longRequestId = 'a'.repeat(128)
  const longRequest = await request(runtime, '/api/agent/witops-audit', {
    method: 'POST',
    agentCredential: enrolled.credential,
    body: { records: [record(longRequestId)] },
  })
  assert.equal(longRequest.status, 200)
  const tooLongRequest = await request(runtime, '/api/agent/witops-audit', {
    method: 'POST',
    agentCredential: enrolled.credential,
    body: { records: [record('a'.repeat(129))] },
  })
  assert.equal(tooLongRequest.status, 400)

  const row = runtime.db
    .prepare(`
      SELECT actor_user_id, actor_agent_id, action, correlation_id, detail_json
      FROM audit_event
      WHERE action = ? AND correlation_id = ?
    `)
    .get(WITOPS_AGENT_AUDIT_ACTION, requestId)
  assert.equal(row.actor_user_id, user.id)
  assert.equal(row.actor_agent_id, enrolled.agentId)
  assert.equal(row.correlation_id, requestId)
  assert.equal(row.detail_json.includes('must not be stored'), false)
  assert.equal(row.detail_json.includes('secret.txt'), false)
  assert.equal(row.detail_json.includes('forged-user'), false)
  assert.equal(JSON.parse(row.detail_json).requirementCode, 'R37097')
  assert.equal(JSON.parse(row.detail_json).workitemCode, 'T12345')

  const invalidBody = {
    records: [
      record('audit-request-valid-but-rejected'),
      record('audit-request-invalid', {
        occurredAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      }),
    ],
  }
  const countBeforeInvalid = runtime.db
    .prepare('SELECT COUNT(*) AS count FROM audit_event WHERE action = ?')
    .get(WITOPS_AGENT_AUDIT_ACTION).count
  const invalid = await request(runtime, '/api/agent/witops-audit', {
    method: 'POST',
    agentCredential: enrolled.credential,
    body: invalidBody,
  })
  assert.equal(invalid.status, 400)
  assert.equal(
    runtime.db
      .prepare('SELECT COUNT(*) AS count FROM audit_event WHERE action = ?')
      .get(WITOPS_AGENT_AUDIT_ACTION).count,
    countBeforeInvalid,
  )

  const login = await request(runtime, '/api/auth/login', {
    method: 'POST',
    body: { username: user.username, password: PASSWORD },
  })
  assert.equal(login.status, 200)
  const cookie = String((login.headers['set-cookie'] || [])[0] || '').split(';')[0]
  const auditList = await request(runtime, '/api/admin/audit?limit=20', { cookie })
  assert.equal(auditList.status, 200)
  const event = auditList.body.events.find((item) => item.correlationId === requestId)
  assert.ok(event)
  assert.equal(event.actorAgentId, enrolled.agentId)
  assert.equal(event.detail.kind, 'task')
  assert.equal(event.detail.stage, 'completed')
  const byRequestId = await request(
    runtime,
    `/api/admin/audit?requestId=${encodeURIComponent(requestId)}`,
    { cookie },
  )
  assert.equal(byRequestId.status, 200)
  assert.deepEqual(
    byRequestId.body.events.map((item) => item.correlationId),
    [requestId],
  )
  const longByRequestId = await request(
    runtime,
    `/api/admin/audit?requestId=${encodeURIComponent(longRequestId)}`,
    { cookie },
  )
  assert.equal(longByRequestId.status, 200)
  assert.deepEqual(
    longByRequestId.body.events.map((item) => item.correlationId),
    [longRequestId],
  )

  const viewer = await createUser(runtime.db, {
    username: 'audit-viewer',
    displayName: '审计只读用户',
    password: PASSWORD,
    systemAdmin: false,
    mustChangePassword: false,
  })
  runtime.db
    .prepare(`
      INSERT INTO team_member(team_id, user_id, role, created_at, updated_at)
      VALUES ('team-1', ?, 'member', ?, ?)
    `)
    .run(viewer.id, now, now)
  const viewerLogin = await request(runtime, '/api/auth/login', {
    method: 'POST',
    body: { username: viewer.username, password: PASSWORD },
  })
  assert.equal(viewerLogin.status, 200)
  const viewerCookie = String((viewerLogin.headers['set-cookie'] || [])[0] || '').split(';')[0]
  const denied = await request(runtime, '/api/admin/audit', { cookie: viewerCookie })
  assert.equal(denied.status, 403)

  let limited = null
  for (let index = 0; index < 40; index += 1) {
    const response = await request(runtime, '/api/agent/witops-audit', {
      method: 'POST',
      agentCredential: enrolled.credential,
      body: {
        records: [record(`audit-rate-${String(index).padStart(4, '0')}`)],
      },
    })
    if (response.status === 429) {
      limited = response
      break
    }
    assert.equal(response.status, 200, JSON.stringify(response.body))
  }
  assert.equal(limited?.status, 429)
  assert.equal(limited?.body?.code, 'RATE_LIMITED')

  runtime.db.prepare("UPDATE user_account SET status = 'disabled' WHERE id = ?").run(user.id)
  const disabled = await request(runtime, '/api/agent/witops-audit', {
    method: 'POST',
    agentCredential: enrolled.credential,
    body: { records: [record('audit-request-disabled')] },
  })
  assert.equal(disabled.status, 401)
  runtime.db.prepare("UPDATE user_account SET status = 'active' WHERE id = ?").run(user.id)

  runtime.services.agentService.revokeDevice(actor, enrolled.agentId, { teamId: 'team-1' })
  const revoked = await request(runtime, '/api/agent/witops-audit', {
    method: 'POST',
    agentCredential: enrolled.credential,
    body: { records: [record('audit-request-revoked')] },
  })
  assert.equal(revoked.status, 401)
})

test('WitOps Agent 审计仅清理 30 天前同类 action', () => {
  const db = openDatabase({
    databaseFile: ':memory:',
    fallbackRepositories: [],
    importLegacyRepositories: false,
    legacyJsonImport: false,
  })
  try {
    const now = new Date('2026-11-30T12:00:00.000Z')
    const old = new Date(now.getTime() - WITOPS_AGENT_AUDIT_RETENTION_MS - 1).toISOString()
    const recent = new Date(now.getTime() - WITOPS_AGENT_AUDIT_RETENTION_MS + 1).toISOString()
    for (const [correlationId, occurredAt] of [
      ['audit-old-witops', old],
      ['audit-recent-witops', recent],
      ['audit-old-other', old],
    ]) {
      appendAuditEvent(db, {
        action: correlationId === 'audit-old-other' ? 'other_action' : WITOPS_AGENT_AUDIT_ACTION,
        targetType: 'test',
        correlationId,
        occurredAt,
      })
    }

    const result = cleanupWitopsAgentAudit(db, { now })
    assert.equal(result.deleted, 1)
    assert.deepEqual(
      db
        .prepare('SELECT correlation_id FROM audit_event ORDER BY correlation_id')
        .all()
        .map((item) => item.correlation_id),
      ['audit-old-other', 'audit-recent-witops'],
    )
  } finally {
    db.close()
  }
})
