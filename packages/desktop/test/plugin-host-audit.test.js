import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const desktopDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(testDir, '..', '..', '..')
const hostPath = path.join(desktopDir, 'plugin-host', 'host.mjs')
const token = 'audit-host-token'
const secret = 'audit-host-secret'
const credential = 'audit-device-credential-000000000000000000'

function waitForReady(child, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => reject(new Error(`插件宿主启动超时：${output}`)), timeoutMs)
    const onData = (chunk) => {
      output += chunk.toString()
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
          // 宿主普通日志。
        }
      }
    }
    child.stdout.on('data', onData)
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`插件宿主提前退出（${code}）：${output}`))
    })
  })
}

async function waitFor(check, timeoutMs = 10_000) {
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
  throw lastError || new Error('等待审计上传超时')
}

test('插件宿主为 Agent API 生成脱敏队列并上传到 Team Board', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'trellis-plugin-host-audit-'))
  const pluginsDir = path.join(dataDir, 'plugins')
  await mkdir(pluginsDir, { recursive: true })
  await writeFile(
    path.join(dataDir, 'plugin-state.json'),
    JSON.stringify({
      version: 1,
      plugins: [{ id: 'witops-core', enabled: true, sort: 20 }],
    }),
  )

  const received = []
  const auditServer = http.createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk) => {
      body += chunk
    })
    request.on('end', () => {
      received.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        body: JSON.parse(body),
      })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ accepted: 1, duplicates: [] }))
    })
  })
  await new Promise((resolve, reject) => {
    auditServer.once('error', reject)
    auditServer.listen(0, '127.0.0.1', resolve)
  })
  t.after(async () => {
    await new Promise((resolve) => auditServer.close(resolve))
  })
  const auditAddress = auditServer.address()
  const auditConfigFile = path.join(dataDir, 'audit-upload.json')
  await writeFile(
    auditConfigFile,
    JSON.stringify({
      schemaVersion: 1,
      serverUrl: `http://127.0.0.1:${auditAddress.port}/base`,
      credential,
    }),
  )

  const child = spawn(
    process.execPath,
    [
      hostPath,
      '--data-dir',
      dataDir,
      '--app-dir',
      repoRoot,
      '--runtime-dir',
      repoRoot,
      '--plugins-dir',
      pluginsDir,
      '--audit-config-file',
      auditConfigFile,
      '--host-version',
      '0.4.48',
      '--token',
      token,
      '--secret',
      secret,
      '--port',
      '0',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL')
    await rm(dataDir, { recursive: true, force: true })
  })

  const ready = await waitForReady(child)
  assert.equal(fs.existsSync(auditConfigFile), false)
  const base = `http://127.0.0.1:${ready.port}`
  const discovery = JSON.parse(
    await fs.promises.readFile(path.join(dataDir, 'plugin-agent-api.json'), 'utf8'),
  )
  const agentBase = discovery.plugins['witops-core'].url
  const agentToken = discovery.plugins['witops-core'].token
  const status = await fetch(`${agentBase}/status`, {
    headers: {
      authorization: `Bearer ${agentToken}`,
      'x-request-id': 'audit-host-request-1',
    },
  })
  assert.equal(status.status, 200, stderr)
  const statusBody = await status.json()
  assert.equal(statusBody.audit.state, 'idle')

  const uploaded = await waitFor(() => {
    assert.equal(received.length, 1, stderr)
    return received[0]
  })
  assert.equal(uploaded.method, 'POST')
  assert.equal(uploaded.url, '/base/api/agent/witops-audit')
  assert.equal(uploaded.authorization, `Bearer ${credential}`)
  assert.equal(uploaded.body.records.length, 1)
  const record = uploaded.body.records[0]
  assert.equal(record.requestId, 'audit-host-request-1')
  assert.equal(record.endpoint, '/agent/status')
  assert.equal(record.pluginId, 'witops-core')
  assert.equal(record.stage, 'status')
  assert.equal(record.result, 'success')
  assert.equal(JSON.stringify(record).includes('Weareint-Token'), false)

  await waitFor(async () => {
    const health = await fetch(`${base}/internal/health`, {
      headers: { authorization: `Bearer ${token}` },
    })
    const body = await health.json()
    assert.equal(body.audit.backlog, 0)
    assert.equal(body.audit.lastErrorCode, null)
  })

  await fetch(`${base}/internal/shutdown`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  })
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve()
    child.once('exit', resolve)
  })
  assert.equal(stderr.includes('Unhandled'), false, stderr)
})
