import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(
  new URL('../agent-skill/witops-workitem/scripts/witops-agent.mjs', import.meta.url),
)

function runCli(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, ...env },
      cwd: env.TRELLIS_AGENT_API_FILE ? path.dirname(env.TRELLIS_AGENT_API_FILE) : process.cwd(),
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'x-request-id': 'request-from-server',
  })
  res.end(JSON.stringify(body))
}

test('CLI 读取 loopback discovery 并覆盖全部命令与退出码', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'witops-agent-cli-'))
  let authenticated = true
  let terminalFailure = false
  let redirectOnce = false
  let witopsUnauthorized = false
  const requests = []
  const server = http.createServer((request, res) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk
    })
    request.on('end', () => {
      if (request.headers.authorization !== 'Bearer local-test-token') {
        sendJson(res, 401, {
          error: 'Agent API token 无效',
          code: 'WITOPS_AGENT_TOKEN_INVALID',
        })
        return
      }
      const url = new URL(request.url, 'http://127.0.0.1')
      if (witopsUnauthorized && url.pathname === '/agent/requirement') {
        sendJson(res, 401, {
          error: 'WitOps 用户未登录',
          code: 'WITOPS_USER_UNKNOWN',
        })
        return
      }
      if (url.pathname === '/agent/status' && redirectOnce) {
        redirectOnce = false
        res.writeHead(302, { location: 'https://example.com/agent/status' })
        res.end()
        return
      }
      requests.push({
        method: request.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        authorization: request.headers.authorization,
        body: body ? JSON.parse(body) : null,
      })
      const ok = (value) =>
        sendJson(res, 200, {
          ok: true,
          requestId: 'request-from-server',
          stage: 'test',
          ...value,
        })
      if (url.pathname === '/agent/status') {
        return ok({
          authenticated,
          ready: authenticated,
          projects: [{ repositoryId: 'repo', name: 'Repo', path: root }],
        })
      }
      if (url.pathname === '/agent/requirement') {
        return ok({
          requirement: {
            code: url.searchParams.get('code'),
            mode: 'product',
            storyId: '100',
          },
        })
      }
      if (url.pathname === '/agent/catalog/projects') return ok({ items: [] })
      if (url.pathname === '/agent/catalog/modules') return ok({ items: [] })
      if (url.pathname === '/agent/catalog/users') return ok({ items: [] })
      if (url.pathname === '/agent/catalog/dictionaries') return ok({ dictionaries: {} })
      if (url.pathname === '/agent/flows') return ok({ items: [] })
      if (url.pathname === '/agent/preview') {
        if (terminalFailure) {
          sendJson(res, 500, {
            ok: false,
            requestId: 'request-from-server',
            code: 'PLATFORM_FAILED',
            error: 'terminal failure',
          })
          return
        }
        return ok({
          idempotencyKey: 'sha256:' + 'a'.repeat(64),
          payloadHash: 'sha256:' + 'b'.repeat(64),
          missing: [],
        })
      }
      if (url.pathname === '/agent/create') {
        sendJson(res, 202, {
          ok: false,
          pending: true,
          requestId: 'request-from-server',
          stage: 'linkPending',
          operation: { stage: 'linkPending', ok: false },
        })
        return
      }
      if (url.pathname === '/agent/operation') {
        return ok({ operation: { stage: 'completed', ok: true } })
      }
      if (url.pathname === '/agent/link') {
        return ok({ operation: { stage: 'completed', ok: true }, linkPending: false })
      }
      sendJson(res, 404, { ok: false, error: 'not found' })
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const discovery = path.join(root, 'plugin-agent-api.json')
  fs.writeFileSync(
    discovery,
    JSON.stringify({
      schemaVersion: 1,
      plugins: {
        'witops-core': {
          url: `http://127.0.0.1:${port}/agent`,
          token: 'local-test-token',
        },
      },
    }),
  )
  const payloadFile = path.join(root, 'payload.json')
  fs.writeFileSync(
    payloadFile,
    JSON.stringify({
      kind: 'task',
      requirementCode: 'R37097',
      fields: { name: 'CLI test' },
      taskKey: 'repo::11-30-cli-test',
    }),
  )
  const env = {
    TRELLIS_AGENT_API_FILE: discovery,
    LOCALAPPDATA: path.join(root, 'empty-local'),
    TRELLIS_DESKTOP_HOME: path.join(root, 'empty-home'),
  }
  try {
    const commands = [
      ['status', '--format', 'json'],
      ['requirement', '--code', 'R37097'],
      ['catalog', 'projects', '--kind', 'product'],
      ['catalog', 'modules', '--product-id', '10'],
      ['catalog', 'users', '--query', 'alice'],
      ['catalog', 'dictionaries', '--kind', 'bug'],
      ['catalog', 'flows', '--kind', 'task'],
      ['preview', '--file', payloadFile],
    ]
    for (const args of commands) {
      const result = await runCli(args, env)
      assert.equal(result.code, 0, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`)
      assert.doesNotMatch(result.stdout, /local-test-token/)
    }
    const create = await runCli(
      [
        'create',
        '--file',
        payloadFile,
        '--confirm',
        '--idempotency-key',
        'sha256:' + 'a'.repeat(64),
        '--payload-hash',
        'sha256:' + 'b'.repeat(64),
      ],
      env,
    )
    assert.equal(create.code, 5, create.stdout)
    const pendingCreate = JSON.parse(create.stdout)
    assert.equal(pendingCreate.requestId, 'request-from-server')
    assert.equal(pendingCreate.pending, true)
    assert.equal(pendingCreate.operation.stage, 'linkPending')

    authenticated = false
    const unauthorized = await runCli(['status'], env)
    assert.equal(unauthorized.code, 4, unauthorized.stdout)
    authenticated = true

    witopsUnauthorized = true
    const witopsUnauthorizedResult = await runCli(['requirement', '--code', 'R37097'], env)
    assert.equal(witopsUnauthorizedResult.code, 4, witopsUnauthorizedResult.stdout)
    witopsUnauthorized = false

    assert.equal((await runCli(['result', '--idempotency-key', 'key-1'], env)).code, 0)
    assert.equal(
      (await runCli(['link-retry', '--idempotency-key', 'key-1', '--task-key', 'repo::task'], env))
        .code,
      0,
    )
    const markdown = await runCli(['status', '--format', 'markdown'], env)
    assert.match(markdown.stdout, /^# WitOps Agent/)
    assert.equal((await runCli(['requirement', '--code', 'bad'], env)).code, 2)
    terminalFailure = true
    assert.equal((await runCli(['preview', '--file', payloadFile], env)).code, 6)
    terminalFailure = false

    const missing = await runCli(['status'], {
      ...env,
      TRELLIS_AGENT_API_FILE: path.join(root, 'missing.json'),
    })
    assert.equal(missing.code, 3)
    assert.match(missing.stdout, /启用 witops-core/)

    const staleDiscovery = path.join(root, 'stale.json')
    fs.writeFileSync(
      staleDiscovery,
      JSON.stringify({
        schemaVersion: 1,
        plugins: {
          'witops-core': { url: 'http://127.0.0.1:1/agent', token: 'stale' },
        },
      }),
    )
    const unreachable = await runCli(['status'], { ...env, TRELLIS_AGENT_API_FILE: staleDiscovery })
    assert.equal(unreachable.code, 3)

    const remoteDiscovery = path.join(root, 'remote.json')
    fs.writeFileSync(
      remoteDiscovery,
      JSON.stringify({
        schemaVersion: 1,
        plugins: {
          'witops-core': { url: 'https://example.com/agent', token: 'remote' },
        },
      }),
    )
    const remote = await runCli(['status'], { ...env, TRELLIS_AGENT_API_FILE: remoteDiscovery })
    assert.equal(remote.code, 3)
    assert.match(remote.stdout, /非 loopback/)

    const staleTokenDiscovery = path.join(root, 'stale-token.json')
    fs.writeFileSync(
      staleTokenDiscovery,
      JSON.stringify({
        schemaVersion: 1,
        plugins: {
          'witops-core': { url: `http://127.0.0.1:${port}/agent`, token: 'stale-token' },
        },
      }),
    )
    const staleToken = await runCli(['status'], {
      ...env,
      TRELLIS_AGENT_API_FILE: staleTokenDiscovery,
    })
    assert.equal(staleToken.code, 3)
    assert.match(staleToken.stdout, /Agent API token 无效/)

    redirectOnce = true
    const redirected = await runCli(['status'], env)
    assert.equal(redirected.code, 3)
    assert.equal(redirectOnce, false)

    assert.ok(requests.every((entry) => entry.authorization === 'Bearer local-test-token'))
    assert.ok(requests.some((entry) => entry.method === 'POST' && entry.path === '/agent/create'))
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(root, { recursive: true, force: true })
  }
})
