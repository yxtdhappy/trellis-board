import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const desktopDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(testDir, '..', '..', '..')
const hostPath = path.join(desktopDir, 'plugin-host', 'host.mjs')
const token = 'test-token'
const secret = 'test-secret'

function waitForReady(child, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`插件宿主启动超时：${buffer}`))
    }, timeoutMs)
    const onData = (chunk) => {
      buffer += chunk.toString()
      for (const line of buffer.split(/\r?\n/)) {
        if (!line.trim()) continue
        try {
          const message = JSON.parse(line)
          if (message.event === 'ready') {
            cleanup()
            resolve(message)
            return
          }
        } catch {
          // 非 JSON 行是宿主日志，忽略。
        }
      }
    }
    const onExit = (code) => {
      cleanup()
      reject(new Error(`插件宿主提前退出（${code}）：${buffer}`))
    }
    const cleanup = () => {
      clearTimeout(timer)
      child.stdout.off('data', onData)
      child.off('exit', onExit)
    }
    child.stdout.on('data', onData)
    child.on('exit', onExit)
  })
}

async function request(base, pathname, options = {}) {
  const headers = { ...(options.headers || {}) }
  if (options.authorized !== false) headers.authorization = `Bearer ${token}`
  const response = await fetch(`${base}${pathname}`, {
    ...options,
    headers,
  })
  const text = await response.text()
  let data = null
  try {
    data = JSON.parse(text)
  } catch {
    data = null
  }
  return { status: response.status, text, data, contentType: response.headers.get('content-type') }
}

function rawRequest(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method: 'GET', headers }, (response) => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => {
        text += chunk
      })
      response.on('end', () => {
        let data = null
        try {
          data = JSON.parse(text)
        } catch {
          data = null
        }
        resolve({ status: response.statusCode, text, data })
      })
    })
    request.on('error', reject)
    request.end()
  })
}

async function waitFor(check, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      return await check()
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }
  throw lastError || new Error('等待超时')
}

test('插件宿主：鉴权、面板重写、生命周期与仓库注入', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'trellis-plugin-host-'))
  const pluginsDir = path.join(dataDir, 'plugins')
  await mkdir(pluginsDir, { recursive: true })
  await writeFile(
    path.join(pluginsDir, 'plugins.json'),
    JSON.stringify(
      {
        version: 1,
        plugins: [
          {
            id: 'accounts-core',
            module: path.join(repoRoot, 'plugins', 'accounts-core', 'index.js'),
            enabled: true,
            sort: 10,
          },
        ],
      },
      null,
      2,
    ),
  )

  const child = spawn(
    process.execPath,
    [
      hostPath,
      '--data-dir',
      dataDir,
      '--app-dir',
      repoRoot,
      '--plugins-dir',
      pluginsDir,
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
  assert.ok(ready.port > 0)
  const base = `http://127.0.0.1:${ready.port}`

  const unauthorized = await request(base, '/internal/plugins', { authorized: false })
  assert.equal(unauthorized.status, 401)

  const list = await request(base, '/internal/plugins')
  assert.equal(list.status, 200)
  assert.ok(list.data.plugins.some((entry) => entry.id === 'accounts-core'))

  const panels = await waitFor(async () => {
    const response = await request(base, '/internal/panels')
    assert.equal(response.status, 200)
    const panel = response.data.panels.find((entry) => entry.pluginId === 'accounts-core')
    if (!panel) {
      const state = await request(base, '/internal/plugins')
      assert.fail(`账号插件面板尚未注册: ${JSON.stringify(state.data.plugins)} / ${stderr}`)
    }
    return panel
  })
  assert.match(panels.src, /^\/api\/plugins\/accounts-core\/panel/)

  const html = await waitFor(async () => {
    const response = await request(base, `/s/${secret}/accounts-core/panel`)
    assert.equal(response.status, 200)
    return response
  })
  assert.match(html.text, new RegExp(`/s/${secret}/accounts-core/panel/app\\.css`))
  assert.doesNotMatch(html.text, /\/api\/plugins\/accounts-core\//)

  const bridge = await request(base, '/plugin-ui/v1/bridge.js')
  assert.equal(bridge.status, 200)

  const wrongSecret = await request(base, '/s/wrong-secret/accounts-core/panel', {
    authorized: false,
  })
  assert.equal(wrongSecret.status, 401)
  const anonymousApi = await request(base, '/api/panels', { authorized: false })
  assert.equal(anonymousApi.status, 401)

  // 桌面端 Tauri 走 /api/plugins/<id>/session，必须由宿主会话层应答，
  // 不能落到插件路由（插件没有 /session 路由）。
  const apiSession = await request(base, '/api/plugins/accounts-core/session')
  assert.equal(apiSession.status, 200)
  assert.equal(typeof apiSession.data?.online, 'boolean')
  const apiSessionAuto = await request(base, '/api/plugins/accounts-core/session/auto', {
    method: 'POST',
  })
  assert.equal(apiSessionAuto.status, 404)

  const empty = await request(base, '/internal/repositories')
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.data.repositories, [])

  const injected = await request(base, '/internal/repositories', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      repositories: [{ id: 'remote-1', name: '示例仓库', path: '/tmp/repo', branchName: 'main' }],
    }),
  })
  assert.equal(injected.status, 200)
  const repositories = await request(base, '/internal/repositories')
  assert.deepEqual(repositories.data.repositories, [
    { id: 'remote-1', name: '示例仓库', path: '/tmp/repo', branchName: 'main' },
  ])

  const stopped = await request(base, '/internal/plugins/accounts-core/stop', { method: 'POST' })
  assert.equal(stopped.status, 200)
  const statusAfterStop = await waitFor(async () => {
    const response = await request(base, `/internal/plugins/accounts-core/logs?tail=10`)
    assert.equal(response.status, 200)
    const state = await request(base, '/internal/plugins')
    const plugin = state.data.plugins.find((entry) => entry.id === 'accounts-core')
    assert.notEqual(plugin.status, 'running')
    return plugin
  })
  assert.notEqual(statusAfterStop.status, 'running')

  const restarted = await request(base, '/internal/plugins/accounts-core/start', { method: 'POST' })
  assert.equal(restarted.status, 200)
  await waitFor(async () => {
    const state = await request(base, '/internal/plugins')
    const plugin = state.data.plugins.find((entry) => entry.id === 'accounts-core')
    assert.equal(plugin.status, 'running')
    return plugin
  })

  const shutdown = await request(base, '/internal/shutdown', { method: 'POST' })
  assert.equal(shutdown.status, 200)
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve()
    child.once('exit', resolve)
  })
  assert.equal(stderr.includes('Unhandled'), false, stderr)
})

test('插件宿主：空清单可以就绪且不启动插件进程', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'trellis-plugin-host-empty-'))
  const pluginsDir = path.join(dataDir, 'plugins')
  await mkdir(pluginsDir, { recursive: true })
  await writeFile(
    path.join(pluginsDir, 'plugins.json'),
    JSON.stringify({ version: 1, plugins: [] }),
  )

  const child = spawn(
    process.execPath,
    [
      hostPath,
      '--data-dir',
      dataDir,
      '--app-dir',
      repoRoot,
      '--plugins-dir',
      pluginsDir,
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
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL')
    await rm(dataDir, { recursive: true, force: true })
  })

  const ready = await waitForReady(child)
  const base = `http://127.0.0.1:${ready.port}`
  const list = await request(base, '/internal/plugins')
  assert.equal(list.status, 200)
  // 空清单会补齐内置插件，但全部默认禁用，不拉起任何插件进程。
  assert.equal(list.data.plugins.length, 6)
  assert.ok(list.data.plugins.every((plugin) => plugin.status !== 'running'))
  // 旧 plugins.json 被迁移为 plugins.json.migrated，且新生成极简 plugin-state.json。
  assert.equal(fs.existsSync(path.join(pluginsDir, 'plugins.json')), false)
  assert.equal(fs.existsSync(path.join(pluginsDir, 'plugins.json.migrated')), true)
  const stateDoc = JSON.parse(fs.readFileSync(path.join(dataDir, 'plugin-state.json'), 'utf8'))
  assert.equal(stateDoc.plugins.length, 6)
  assert.equal(stateDoc.plugins[0].config, undefined)

  const panels = await request(base, '/internal/panels')
  assert.deepEqual(panels.data.panels, [])
  await request(base, '/internal/shutdown', { method: 'POST' })
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve()
    child.once('exit', resolve)
  })
})

test('插件宿主：无 plugins.json 启动不生成 plugins.json 并向插件暴露当前登录用户', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'trellis-plugin-host-nouser-'))
  const pluginsDir = path.join(dataDir, 'plugins')
  await mkdir(pluginsDir, { recursive: true })
  await writeFile(
    path.join(dataDir, 'plugin-state.json'),
    JSON.stringify({
      version: 1,
      plugins: [
        {
          id: 'repo-consumer',
          module: path.join(
            repoRoot,
            'packages',
            'test-support',
            'fixtures',
            'plugins',
            'repo-consumer',
            'index.js',
          ),
          enabled: true,
          sort: 10,
        },
      ],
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
      '--plugins-dir',
      pluginsDir,
      '--user-json',
      JSON.stringify({
        userId: 'u-42',
        username: 'kanyifei',
        serverUrl: 'http://board.internal:4317',
      }),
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
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL')
    await rm(dataDir, { recursive: true, force: true })
  })

  const ready = await waitForReady(child)
  const base = `http://127.0.0.1:${ready.port}`
  assert.equal(fs.existsSync(path.join(pluginsDir, 'plugins.json')), false)

  const userRes = await waitFor(async () => {
    const res = await request(base, '/internal/plugins/repo-consumer/request', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'GET', path: '/user' }),
    })
    assert.equal(res.status, 200)
    assert.equal(res.data.ok, true)
    return res.data.data
  })
  assert.deepEqual(userRes, {
    user: {
      userId: 'u-42',
      username: 'kanyifei',
      displayName: 'kanyifei',
      serverUrl: 'http://board.internal:4317',
    },
  })

  await request(base, '/internal/shutdown', { method: 'POST' })
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve()
    child.once('exit', resolve)
  })
})

test('插件宿主：Agent API 发现文件、Bearer/Origin 与启用状态边界', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'trellis-plugin-host-agent-api-'))
  const pluginsDir = path.join(dataDir, 'plugins')
  await mkdir(pluginsDir, { recursive: true })
  await writeFile(
    path.join(dataDir, 'plugin-state.json'),
    JSON.stringify({
      version: 1,
      plugins: [
        {
          id: 'witops-core',
          enabled: true,
          sort: 20,
        },
      ],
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
  const base = `http://127.0.0.1:${ready.port}`
  const discoveryFile = path.join(dataDir, 'plugin-agent-api.json')
  const discovery = JSON.parse(await fs.promises.readFile(discoveryFile, 'utf8'))
  assert.equal(discovery.schemaVersion, 1)
  assert.match(discovery.plugins['witops-core'].url, /\/s\/test-secret\/witops-core\/agent$/)
  assert.match(discovery.plugins['witops-core'].token, /^[a-f0-9]{64}$/)
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(discoveryFile).mode & 0o777, 0o600)
  }

  const agentBase = discovery.plugins['witops-core'].url
  const agentToken = discovery.plugins['witops-core'].token
  const withoutToken = await fetch(`${agentBase}/status`)
  assert.equal(withoutToken.status, 401)

  const wrongToken = await fetch(`${agentBase}/status`, {
    headers: { authorization: 'Bearer wrong-token' },
  })
  assert.equal(wrongToken.status, 401)

  const wrongHost = await rawRequest(`${agentBase}/status`, {
    authorization: `Bearer ${agentToken}`,
    host: 'evil.example',
  })
  assert.equal(wrongHost.status, 403)
  assert.equal(wrongHost.data.code, 'WITOPS_HOST_REJECTED')

  const wrongOrigin = await fetch(`${agentBase}/status`, {
    headers: {
      authorization: `Bearer ${agentToken}`,
      origin: 'https://evil.example',
    },
  })
  assert.equal(wrongOrigin.status, 403)

  const valid = await fetch(`${agentBase}/status`, {
    headers: {
      authorization: `Bearer ${agentToken}`,
      'x-request-id': 'agent-request-123',
    },
  })
  assert.equal(valid.status, 200, stderr)
  assert.equal(valid.headers.get('x-request-id'), 'agent-request-123')
  const validBody = await valid.json()
  assert.equal(validBody.requestId, 'agent-request-123')
  assert.equal(validBody.plugin.id, 'witops-core')

  const disabled = await request(base, '/internal/plugins/witops-core/stop', {
    method: 'POST',
  })
  assert.equal(disabled.status, 200)
  const unavailable = await fetch(`${agentBase}/status`, {
    headers: { authorization: `Bearer ${agentToken}` },
  })
  assert.equal(unavailable.status, 503)
  const unavailableBody = await unavailable.json()
  assert.equal(unavailableBody.code, 'WITOPS_PLUGIN_NOT_ENABLED')
  const stoppedDiscovery = JSON.parse(await fs.promises.readFile(discoveryFile, 'utf8'))
  assert.deepEqual(stoppedDiscovery.plugins, {})

  await request(base, '/internal/shutdown', { method: 'POST' })
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve()
    child.once('exit', resolve)
  })
  assert.equal(fs.existsSync(discoveryFile), false)
})
