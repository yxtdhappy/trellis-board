import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const taskDir = path.resolve(scriptDir, '..')
const repoRoot = path.resolve(taskDir, '../../..')
const hostPath = path.join(repoRoot, 'packages', 'desktop', 'plugin-host', 'host.mjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-witops-audit-e2e-'))
const dataDir = path.join(root, 'team-data')
const hostDataDir = path.join(root, 'host-data')
const pluginsDir = path.join(hostDataDir, 'plugins')
const databaseFile = path.join(dataDir, 'board.sqlite')
const auditConfigFile = path.join(hostDataDir, 'audit-upload.json')
const hostLogFile = path.join(taskDir, 'research', 'audit-e2e-host.log')
const serverLogFile = path.join(taskDir, 'research', 'audit-e2e-server.log')
const evidenceFile = path.join(taskDir, 'research', 'audit-e2e-evidence.json')
const hostToken = 'audit-e2e-host-token'
const hostSecret = 'audit-e2e-host-secret'
const password = 'Audit-E2E-Password-123'
const boardPort = await freePort()
const BOARD_ORIGIN = `http://127.0.0.1:${boardPort}`
const BOARD_HOST = `127.0.0.1:${boardPort}`

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}

fs.mkdirSync(dataDir, { recursive: true })
fs.mkdirSync(pluginsDir, { recursive: true })
fs.writeFileSync(hostLogFile, '')
fs.writeFileSync(serverLogFile, '')

const { createTeamRuntime } = await import(
  pathToFileURL(path.join(repoRoot, 'packages', 'server', 'team', 'http.js')).href
)
const { createUser } = await import(
  pathToFileURL(path.join(repoRoot, 'packages', 'server', 'team', 'auth.js')).href
)
const { appendAuditEvent } = await import(
  pathToFileURL(path.join(repoRoot, 'packages', 'server', 'team', 'audit.js')).href
)
const { WITOPS_AGENT_AUDIT_ACTION } = await import(
  pathToFileURL(path.join(repoRoot, 'packages', 'server', 'team', 'witops-agent-audit.js')).href
)

function append(file, value) {
  fs.appendFileSync(file, `${typeof value === 'string' ? value : JSON.stringify(value)}\n`)
}

const tracker = {
  info(message, detail) {
    append(serverLogFile, { level: 'info', message, detail })
  },
  warn(message, detail) {
    append(serverLogFile, { level: 'warn', message, detail })
  },
  error(message, detail) {
    append(serverLogFile, { level: 'error', message, detail })
  },
}

function teamConfig(port = 0) {
  return {
    mode: 'team',
    bindHost: '127.0.0.1',
    port,
    publicUrl: new URL(BOARD_ORIGIN),
    publicOrigin: BOARD_ORIGIN,
    sessionTtlMs: 12 * 60 * 60 * 1000,
    agentStaleMs: 60_000,
    cookieSecure: false,
    trustProxy: false,
    allowLocalGitRemotes: false,
  }
}

function request(url, { method = 'GET', body = null, headers = {}, host = BOARD_HOST } = {}) {
  const payload = body == null ? null : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const requestHeaders = { ...headers, host }
    if (payload != null) {
      requestHeaders['content-type'] = 'application/json'
      requestHeaders['content-length'] = Buffer.byteLength(payload)
    }
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: requestHeaders,
      },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let data = null
          try {
            data = text ? JSON.parse(text) : null
          } catch {
            data = text
          }
          resolve({ status: response.statusCode, headers: response.headers, data })
        })
      },
    )
    req.on('error', reject)
    if (payload != null) req.write(payload)
    req.end()
  })
}

async function waitFor(check, timeoutMs = 20_000, label = '条件') {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      return await check()
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  throw lastError || new Error(`${label}等待超时`)
}

function waitForHost(child) {
  return new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => reject(new Error(`插件宿主启动超时：${output}`)), 30_000)
    const onData = (chunk) => {
      const text = chunk.toString()
      output += text
      append(hostLogFile, text.trimEnd())
      for (const line of output.split(/\r?\n/)) {
        if (!line.trim()) continue
        try {
          const message = JSON.parse(line)
          if (message.event === 'ready') {
            clearTimeout(timer)
            child.stdout.off('data', onData)
            resolve(message)
            return
          }
        } catch {
          // 普通日志。
        }
      }
    }
    child.stdout.on('data', onData)
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`插件宿主提前退出：${code}`))
    })
  })
}

async function startHost(user) {
  fs.writeFileSync(
    path.join(hostDataDir, 'plugin-state.json'),
    JSON.stringify({
      version: 1,
      plugins: [{ id: 'witops-core', enabled: true, sort: 20 }],
    }),
  )
  const child = spawn(
    process.execPath,
    [
      hostPath,
      '--data-dir',
      hostDataDir,
      '--app-dir',
      repoRoot,
      '--runtime-dir',
      repoRoot,
      '--plugins-dir',
      pluginsDir,
      '--audit-config-file',
      auditConfigFile,
      '--user-json',
      JSON.stringify({
        userId: user.id,
        username: user.username,
        serverUrl: 'http://127.0.0.1/board',
      }),
      '--host-version',
      '0.4.48',
      '--token',
      hostToken,
      '--secret',
      hostSecret,
      '--port',
      '0',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  child.stderr.on('data', (chunk) => append(hostLogFile, chunk.toString().trimEnd()))
  const ready = await waitForHost(child)
  return {
    child,
    base: `http://127.0.0.1:${ready.port}`,
  }
}

async function stopHost(host) {
  await request(`${host.base}/internal/shutdown`, {
    method: 'POST',
    headers: { authorization: `Bearer ${hostToken}` },
    body: {},
  }).catch(() => null)
  await new Promise((resolve) => {
    if (host.child.exitCode !== null) return resolve()
    host.child.once('exit', resolve)
  })
}

async function login(runtime) {
  const response = await request(`http://127.0.0.1:${runtime.address().port}/api/auth/login`, {
    method: 'POST',
    headers: { origin: BOARD_ORIGIN },
    body: { username: 'audit-e2e-admin', password },
  })
  assert.equal(response.status, 200, JSON.stringify(response.data))
  return String((response.headers['set-cookie'] || [])[0] || '').split(';')[0]
}

async function auditByRequestId(runtime, cookie, requestId) {
  const response = await request(
    `http://127.0.0.1:${runtime.address().port}/api/admin/audit?requestId=${encodeURIComponent(requestId)}`,
    { headers: { cookie } },
  )
  assert.equal(response.status, 200, JSON.stringify(response.data))
  return response.data.events[0] || null
}

let runtime = await createTeamRuntime({
  config: teamConfig(boardPort),
  databaseFile,
  dataDir,
  logger: tracker,
  requireAdmin: false,
  enablePolling: false,
})
await runtime.start()
let host = null
try {
  const now = new Date().toISOString()
  runtime.db
    .prepare(`
      INSERT INTO team(id, name, slug, status, created_at, updated_at)
      VALUES ('audit-e2e-team', '审计 E2E 团队', 'audit-e2e-team', 'active', ?, ?)
    `)
    .run(now, now)
  const user = await createUser(runtime.db, {
    username: 'audit-e2e-admin',
    displayName: '审计 E2E 管理员',
    password,
    systemAdmin: true,
    mustChangePassword: false,
  })
  runtime.db
    .prepare(`
      INSERT INTO team_member(team_id, user_id, role, created_at, updated_at)
      VALUES ('audit-e2e-team', ?, 'admin', ?, ?)
    `)
    .run(user.id, now, now)
  const actor = runtime.services.taskSpaces.actorContext(user.id)
  const pairing = runtime.services.agentService.createPairingCode(actor, {
    teamId: 'audit-e2e-team',
  })
  const enrolled = runtime.services.agentService.enroll(
    {
      protocolVersion: 3,
      agentVersion: '0.1.0',
      platform: 'win32',
      deviceName: 'Audit E2E Device',
      pairingCode: pairing.pairingCode,
    },
    { ip: 'audit-e2e' },
  )

  const serverPort = runtime.address().port
  fs.writeFileSync(
    auditConfigFile,
    JSON.stringify({
      schemaVersion: 1,
      serverUrl: `http://127.0.0.1:${serverPort}`,
      credential: enrolled.credential,
    }),
  )
  host = await startHost(user)
  const discovery = JSON.parse(
    fs.readFileSync(path.join(hostDataDir, 'plugin-agent-api.json'), 'utf8'),
  )
  const agentBase = discovery.plugins['witops-core'].url
  const agentToken = discovery.plugins['witops-core'].token

  const onlineRequestId = 'audit-e2e-online-1'
  const onlineResponse = await request(`${agentBase}/status`, {
    headers: {
      authorization: `Bearer ${agentToken}`,
      'x-request-id': onlineRequestId,
    },
  })
  assert.equal(onlineResponse.status, 200, JSON.stringify(onlineResponse.data))
  const cookie = await login(runtime)
  const onlineAudit = await waitFor(
    () => auditByRequestId(runtime, cookie, onlineRequestId),
    20_000,
    '在线审计落库',
  )
  assert.equal(onlineAudit.correlationId, onlineRequestId)
  assert.equal(onlineAudit.detail.endpoint, '/agent/status')

  await runtime.stop()
  runtime = null
  const offlineRequestId = 'audit-e2e-offline-1'
  const offlineResponse = await request(`${agentBase}/preview`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${agentToken}`,
      'x-request-id': offlineRequestId,
    },
    body: { kind: 'task', requirementCode: 'R37097' },
  })
  assert.equal(Number.isInteger(offlineResponse.status), true)
  await waitFor(async () => {
    const health = await request(`${host.base}/internal/health`, {
      headers: { authorization: `Bearer ${hostToken}` },
    })
    assert.equal(health.status, 200)
    assert.ok(health.data.audit.backlog >= 1)
  }, 10_000, '离线队列')

  await stopHost(host)
  host = null
  runtime = await createTeamRuntime({
    config: teamConfig(serverPort),
    databaseFile,
    dataDir,
    logger: tracker,
    requireAdmin: false,
    enablePolling: false,
  })
  await runtime.start()

  fs.writeFileSync(
    auditConfigFile,
    JSON.stringify({
      schemaVersion: 1,
      serverUrl: `http://127.0.0.1:${serverPort}`,
      credential: enrolled.credential,
    }),
  )
  host = await startHost(user)
  const cookieAfterRestart = await login(runtime)
  const offlineAudit = await waitFor(
    () => auditByRequestId(runtime, cookieAfterRestart, offlineRequestId),
    20_000,
    '离线审计补传',
  )
  assert.equal(offlineAudit.correlationId, offlineRequestId)
  assert.equal(offlineAudit.detail.endpoint, '/agent/preview')
  await waitFor(async () => {
    const health = await request(`${host.base}/internal/health`, {
      headers: { authorization: `Bearer ${hostToken}` },
    })
    assert.equal(health.data.audit.backlog, 0)
  }, 10_000, '审计队列清空')

  const retentionNow = new Date()
  const expired = new Date(retentionNow.getTime() - 31 * 24 * 60 * 60 * 1000).toISOString()
  const recent = new Date(retentionNow.getTime() - 29 * 24 * 60 * 60 * 1000).toISOString()
  appendAuditEvent(runtime.db, {
    action: WITOPS_AGENT_AUDIT_ACTION,
    targetType: 'witops_workitem',
    correlationId: 'audit-e2e-retention-old',
    occurredAt: expired,
  })
  appendAuditEvent(runtime.db, {
    action: WITOPS_AGENT_AUDIT_ACTION,
    targetType: 'witops_workitem',
    correlationId: 'audit-e2e-retention-recent',
    occurredAt: recent,
  })
  appendAuditEvent(runtime.db, {
    action: 'other_action',
    targetType: 'test',
    correlationId: 'audit-e2e-other-old',
    occurredAt: expired,
  })
  const retention = runtime.services.witopsAgentAuditRetention.run()
  assert.equal(retention.deleted, 1)

  const evidence = {
    onlineRequestId,
    offlineRequestId,
    onlineStatus: onlineResponse.status,
    offlineStatus: offlineResponse.status,
    onlineAudit: {
      actorUserIdMatches: onlineAudit.actorUserId === user.id,
      actorAgentIdMatches: onlineAudit.actorAgentId === enrolled.agentId,
      endpoint: onlineAudit.detail.endpoint,
      stage: onlineAudit.detail.stage,
    },
    offlineAudit: {
      actorUserIdMatches: offlineAudit.actorUserId === user.id,
      actorAgentIdMatches: offlineAudit.actorAgentId === enrolled.agentId,
      endpoint: offlineAudit.detail.endpoint,
      stage: offlineAudit.detail.stage,
    },
    retention,
    databaseSchemaVersion: runtime.db
      .prepare("SELECT value FROM app_meta WHERE key = 'schema_version'")
      .get().value,
    queueBytes: fs.statSync(path.join(hostDataDir, 'agent-audit-queue.jsonl')).size,
    hostLogHasUploadSuccess: fs.readFileSync(hostLogFile, 'utf8').includes('审计上传完成'),
    secretValuesInLogs:
      fs.readFileSync(hostLogFile, 'utf8').includes(enrolled.credential) ||
      fs.readFileSync(serverLogFile, 'utf8').includes(enrolled.credential),
  }
  fs.writeFileSync(evidenceFile, `${JSON.stringify(evidence, null, 2)}\n`)
  assert.equal(evidence.secretValuesInLogs, false)
} finally {
  if (host) await stopHost(host).catch(() => null)
  if (runtime) await runtime.stop().catch(() => null)
  fs.rmSync(root, { recursive: true, force: true })
}
