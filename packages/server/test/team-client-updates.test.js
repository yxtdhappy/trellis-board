import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { resolveClientUpdatesDir } from '../config.js'
import { createUser } from '../team/auth.js'
import { normalizeClientUpdatesUrl } from '../team/client-updates-config.js'
import { createTeamRuntime } from '../team/http.js'

const SILENT_LOGGER = { info() {}, warn() {}, error() {} }

function testConfig(extra = {}) {
  return {
    mode: 'team',
    bindHost: '127.0.0.1',
    port: 0,
    sessionTtlMs: 12 * 60 * 60 * 1000,
    agentStaleMs: 60_000,
    trustProxy: false,
    allowLocalGitRemotes: false,
    pluginsDisabled: true,
    pluginAllowlist: [],
    ...extra,
  }
}

function sendRequest(runtime, pathname, { method = 'GET', headers = {}, body = null } = {}) {
  const address = runtime.address()
  const payload = body == null ? null : typeof body === 'string' ? body : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: address.port,
        path: pathname,
        method,
        headers: {
          host: `127.0.0.1:${address.port}`,
          ...(method !== 'GET' && method !== 'HEAD'
            ? { origin: `http://127.0.0.1:${address.port}` }
            : {}),
          ...(payload != null
            ? {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(payload),
              }
            : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        })
      },
    )
    req.on('error', reject)
    if (payload != null) req.write(payload)
    req.end()
  })
}

async function loginCookie(runtime, username, password) {
  const res = await sendRequest(runtime, '/api/auth/login', {
    method: 'POST',
    body: { username, password },
  })
  assert.equal(res.status, 200, `login failed for ${username}: ${res.body.toString('utf8')}`)
  const setCookies = Array.isArray(res.headers['set-cookie'])
    ? res.headers['set-cookie']
    : [res.headers['set-cookie']].filter(Boolean)
  const sessionCookie = setCookies.map((item) => item.split(';')[0]).join('; ')
  assert.ok(sessionCookie, 'expected session cookie')
  return sessionCookie
}

function startMockUpstream(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler)
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolve({
        baseUrl: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(done)),
      })
    })
  })
}

test('resolveClientUpdatesDir defaults to <dataDir>/client-updates and honors TRELLIS_CLIENT_UPDATES_DIR', () => {
  const defaultDir = resolveClientUpdatesDir({
    platform: 'linux',
    env: { TRELLIS_BOARD_DATA_DIR: '/var/lib/trellis-board' },
  })
  assert.equal(defaultDir, '/var/lib/trellis-board/client-updates')

  const overridden = resolveClientUpdatesDir({
    platform: 'linux',
    env: {
      TRELLIS_BOARD_DATA_DIR: '/var/lib/trellis-board',
      TRELLIS_CLIENT_UPDATES_DIR: '/srv/client-releases',
    },
  })
  assert.equal(overridden, '/srv/client-releases')
})

test('normalizeClientUpdatesUrl normalizes valid http/https URLs and rejects invalid values', () => {
  assert.equal(normalizeClientUpdatesUrl(''), '')
  assert.equal(normalizeClientUpdatesUrl('   '), '')
  assert.equal(normalizeClientUpdatesUrl(null), '')
  assert.equal(
    normalizeClientUpdatesUrl('http://oss.weintdata.cn:9000/comm-fat/weint-spec-board/'),
    'http://oss.weintdata.cn:9000/comm-fat/weint-spec-board',
  )
  assert.equal(normalizeClientUpdatesUrl('https://files.example.com/'), 'https://files.example.com')

  for (const invalid of [
    'ftp://oss.weintdata.cn/bucket',
    'not-a-url',
    'http://user:pass@oss.weintdata.cn:9000/comm-fat',
    'http://oss.weintdata.cn:9000/comm-fat?token=1',
    'http://oss.weintdata.cn:9000/comm-fat#frag',
    'http://oss.weintdata.cn:9000/comm-fat/../other',
    'http://oss.weintdata.cn:9000/comm-fat//sub',
    'http://oss.weintdata.cn:9000/comm-fat\\sub',
  ]) {
    assert.throws(
      () => normalizeClientUpdatesUrl(invalid),
      /在线更新源/,
      `should reject ${invalid}`,
    )
  }
})

test('team server hosts /client-updates/latest.json and .zip without auth and enforces path safety', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-client-updates-'))
  const dataDir = path.join(root, 'server')
  const updatesDir = path.join(dataDir, 'client-updates')
  const outsideSecret = path.join(root, 'secret.zip')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(outsideSecret, 'secret-payload')

  const runtime = await createTeamRuntime({
    config: testConfig(),
    databaseFile: path.join(dataDir, 'board.sqlite'),
    dataDir,
    publicDir: path.join(root, 'public'),
    requireAdmin: false,
    enablePolling: false,
    logger: SILENT_LOGGER,
  })
  await runtime.start()

  try {
    const missingDirRes = await sendRequest(runtime, '/client-updates/latest.json')
    assert.equal(missingDirRes.status, 404)

    fs.mkdirSync(updatesDir, { recursive: true })
    const manifestJson = JSON.stringify({
      version: '0.4.59',
      file: 'TrellisBoard_0.4.59_x64-portable.zip',
      sha256: 'a'.repeat(64),
      size: 16,
      notes: 'test',
    })
    const zipBytes = Buffer.from('PK\x03\x04fake-zip-data')
    fs.writeFileSync(path.join(updatesDir, 'latest.json'), manifestJson)
    fs.writeFileSync(path.join(updatesDir, 'TrellisBoard_0.4.59_x64-portable.zip'), zipBytes)
    fs.writeFileSync(path.join(updatesDir, 'notes.txt'), 'not allowed')
    fs.symlinkSync(outsideSecret, path.join(updatesDir, 'escape.zip'))

    const getManifest = await sendRequest(runtime, '/client-updates/latest.json')
    assert.equal(getManifest.status, 200)
    assert.equal(getManifest.headers['content-type'], 'application/json; charset=utf-8')
    assert.equal(getManifest.headers['cache-control'], 'no-store, no-cache, must-revalidate')
    assert.equal(getManifest.body.toString('utf8'), manifestJson)

    const headManifest = await sendRequest(runtime, '/client-updates/latest.json', {
      method: 'HEAD',
    })
    assert.equal(headManifest.status, 200)
    assert.equal(Number(headManifest.headers['content-length']), Buffer.byteLength(manifestJson))
    assert.equal(headManifest.body.length, 0)

    const getZip = await sendRequest(
      runtime,
      '/client-updates/TrellisBoard_0.4.59_x64-portable.zip',
    )
    assert.equal(getZip.status, 200)
    assert.equal(getZip.headers['content-type'], 'application/zip')
    assert.equal(getZip.headers['cache-control'], 'public, max-age=86400')
    assert.equal(
      getZip.headers['content-disposition'],
      'attachment; filename="TrellisBoard_0.4.59_x64-portable.zip"',
    )
    assert.equal(Number(getZip.headers['content-length']), zipBytes.length)
    assert.deepEqual(getZip.body, zipBytes)

    const postRes = await sendRequest(runtime, '/client-updates/latest.json', { method: 'POST' })
    assert.equal(postRes.status, 405)

    const traversal = await sendRequest(runtime, '/client-updates/%2e%2e%2fboard.sqlite')
    assert.equal(traversal.status, 400)

    const nested = await sendRequest(runtime, '/client-updates/sub/file.zip')
    assert.equal(nested.status, 400)

    const unsupported = await sendRequest(runtime, '/client-updates/notes.txt')
    assert.equal(unsupported.status, 404)

    const missingZip = await sendRequest(
      runtime,
      '/client-updates/TrellisBoard_9.9.9_x64-portable.zip',
    )
    assert.equal(missingZip.status, 404)

    const symlinkEscape = await sendRequest(runtime, '/client-updates/escape.zip')
    assert.equal(symlinkEscape.status, 403)
  } finally {
    await runtime.stop()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('system admin configures remote update source with hot-reload proxy and enforces admin-only access', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-client-updates-remote-'))
  const dataDir = path.join(root, 'server')
  const updatesDir = path.join(dataDir, 'client-updates')
  fs.mkdirSync(updatesDir, { recursive: true })

  const localManifest = JSON.stringify({
    version: '0.5.10',
    file: 'TrellisBoard_0.5.10_x64-portable.zip',
    sha256: '1'.repeat(64),
    size: 5,
  })
  fs.writeFileSync(path.join(updatesDir, 'latest.json'), localManifest)

  const remoteZip = Buffer.from('PK\x03\x04remote-oss-zip-payload')
  const remoteManifest = JSON.stringify({
    version: '0.5.20',
    file: 'TrellisBoard_0.5.20_x64-portable.zip',
    sha256: '2'.repeat(64),
    size: remoteZip.length,
    notes: 'from mock oss',
  })

  let upstreamRequests = []
  let oversizeMode = false
  let failUpstream = false
  const upstream = await startMockUpstream((req, res) => {
    upstreamRequests.push(`${req.method} ${req.url}`)
    if (failUpstream) {
      res.writeHead(500, { 'content-type': 'text/plain' })
      res.end('upstream error')
      return
    }
    if (req.url === '/comm-fat/weint-spec-board/latest.json') {
      if (oversizeMode) {
        const big = Buffer.alloc(65 * 1024, 'a')
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': big.length })
        res.end(req.method === 'HEAD' ? undefined : big)
        return
      }
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'cache-control': 'public, max-age=3600',
        'content-length': Buffer.byteLength(remoteManifest),
      })
      res.end(req.method === 'HEAD' ? undefined : remoteManifest)
      return
    }
    if (req.url === '/comm-fat/weint-spec-board/TrellisBoard_0.5.20_x64-portable.zip') {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': remoteZip.length,
      })
      res.end(req.method === 'HEAD' ? undefined : remoteZip)
      return
    }
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('Not Found')
  })

  const runtime = await createTeamRuntime({
    config: testConfig({
      initialAdmin: { username: 'sysadmin', password: 'Password!123' },
    }),
    databaseFile: path.join(dataDir, 'board.sqlite'),
    dataDir,
    publicDir: path.join(root, 'public'),
    requireAdmin: true,
    enablePolling: false,
    logger: SILENT_LOGGER,
  })
  await runtime.start()

  try {
    runtime.db
      .prepare("UPDATE user_account SET must_change_password = 0 WHERE username = 'sysadmin'")
      .run()
    await createUser(runtime.db, {
      username: 'member1',
      displayName: 'Member One',
      password: 'Password!123',
      systemAdmin: false,
      mustChangePassword: false,
    })

    const adminCookie = await loginCookie(runtime, 'sysadmin', 'Password!123')
    const memberCookie = await loginCookie(runtime, 'member1', 'Password!123')
    const remotePrefix = `${upstream.baseUrl}/comm-fat/weint-spec-board`

    // 非系统管理员被 403 拦截
    for (const [method, endpoint, body] of [
      ['GET', '/api/admin/client-updates/config', null],
      ['PATCH', '/api/admin/client-updates/config', { upstreamUrl: remotePrefix }],
      ['POST', '/api/admin/client-updates/config/test', { upstreamUrl: remotePrefix }],
    ]) {
      const res = await sendRequest(runtime, endpoint, {
        method,
        headers: { cookie: memberCookie },
        body,
      })
      assert.equal(res.status, 403, `member should get 403 on ${method} ${endpoint}`)
    }

    // 默认为本地模式
    const initialCfg = await sendRequest(runtime, '/api/admin/client-updates/config', {
      headers: { cookie: adminCookie },
    })
    assert.equal(initialCfg.status, 200)
    const initialBody = JSON.parse(initialCfg.body.toString('utf8'))
    assert.equal(initialBody.config.mode, 'local')
    assert.equal(initialBody.config.upstreamUrl, '')

    // 测试连接有效在线源
    const testOk = await sendRequest(runtime, '/api/admin/client-updates/config/test', {
      method: 'POST',
      headers: { cookie: adminCookie },
      body: { upstreamUrl: `${remotePrefix}/` },
    })
    assert.equal(testOk.status, 200)
    const testOkBody = JSON.parse(testOk.body.toString('utf8'))
    assert.equal(testOkBody.result.ok, true)
    assert.equal(testOkBody.result.version, '0.5.20')
    assert.equal(testOkBody.result.file, 'TrellisBoard_0.5.20_x64-portable.zip')

    // 测试连接不存在的在线路径 -> 返回 ok=false 且提示 404
    const testMissing = await sendRequest(runtime, '/api/admin/client-updates/config/test', {
      method: 'POST',
      headers: { cookie: adminCookie },
      body: { upstreamUrl: `${upstream.baseUrl}/comm-fat/missing` },
    })
    assert.equal(testMissing.status, 200)
    assert.equal(JSON.parse(testMissing.body.toString('utf8')).result.ok, false)

    // 非法地址被 400 拒绝
    const badSave = await sendRequest(runtime, '/api/admin/client-updates/config', {
      method: 'PATCH',
      headers: { cookie: adminCookie },
      body: { upstreamUrl: 'http://user:pass@oss.weintdata.cn:9000/comm-fat' },
    })
    assert.equal(badSave.status, 400)

    // 管理员保存为在线源，立即热生效
    const saveRemote = await sendRequest(runtime, '/api/admin/client-updates/config', {
      method: 'PATCH',
      headers: { cookie: adminCookie },
      body: { upstreamUrl: `${remotePrefix}/` },
    })
    assert.equal(saveRemote.status, 200)
    const savedBody = JSON.parse(saveRemote.body.toString('utf8'))
    assert.equal(savedBody.config.mode, 'remote')
    assert.equal(savedBody.config.upstreamUrl, remotePrefix)
    assert.equal(savedBody.config.updatedBy.username, 'sysadmin')

    // 验证免登录拉取 latest.json（强制 no-store 和 json content-type）
    upstreamRequests = []
    const getManifest = await sendRequest(runtime, '/client-updates/latest.json')
    assert.equal(getManifest.status, 200)
    assert.equal(getManifest.headers['content-type'], 'application/json; charset=utf-8')
    assert.equal(getManifest.headers['cache-control'], 'no-store, no-cache, must-revalidate')
    assert.equal(getManifest.body.toString('utf8'), remoteManifest)

    const headManifest = await sendRequest(runtime, '/client-updates/latest.json', {
      method: 'HEAD',
    })
    assert.equal(headManifest.status, 200)
    assert.equal(headManifest.body.length, 0)

    // 验证免登录流式拉取 .zip
    const getZip = await sendRequest(
      runtime,
      '/client-updates/TrellisBoard_0.5.20_x64-portable.zip',
    )
    assert.equal(getZip.status, 200)
    assert.equal(getZip.headers['content-type'], 'application/zip')
    assert.equal(
      getZip.headers['content-disposition'],
      'attachment; filename="TrellisBoard_0.5.20_x64-portable.zip"',
    )
    assert.equal(Number(getZip.headers['content-length']), remoteZip.length)
    assert.deepEqual(getZip.body, remoteZip)

    // 非法路径在转发给上游前就被拦截
    const reqCountBefore = upstreamRequests.length
    const badPath = await sendRequest(runtime, '/client-updates/%2e%2e%2fsecret.zip')
    assert.equal(badPath.status, 400)
    assert.equal(upstreamRequests.length, reqCountBefore)

    // 上游 404 -> 404
    const missingRemote = await sendRequest(
      runtime,
      '/client-updates/TrellisBoard_9.9.9_x64-portable.zip',
    )
    assert.equal(missingRemote.status, 404)

    // 上游清单超 64 KiB -> 502
    oversizeMode = true
    const oversizeRes = await sendRequest(runtime, '/client-updates/latest.json')
    assert.equal(oversizeRes.status, 502)
    oversizeMode = false

    // 上游 500 -> 502
    failUpstream = true
    const errRes = await sendRequest(runtime, '/client-updates/latest.json')
    assert.equal(errRes.status, 502)
    failUpstream = false

    // 清空恢复本地目录，立即热生效
    const resetLocal = await sendRequest(runtime, '/api/admin/client-updates/config', {
      method: 'PATCH',
      headers: { cookie: adminCookie },
      body: { upstreamUrl: '' },
    })
    assert.equal(resetLocal.status, 200)
    assert.equal(JSON.parse(resetLocal.body.toString('utf8')).config.mode, 'local')

    const backToLocal = await sendRequest(runtime, '/client-updates/latest.json')
    assert.equal(backToLocal.status, 200)
    assert.equal(backToLocal.body.toString('utf8'), localManifest)

    // 审计日志存在变更记录
    const auditRow = runtime.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM audit_event WHERE action = 'client_updates_config_updated'",
      )
      .get()
    assert.equal(auditRow.cnt, 2)
  } finally {
    await runtime.stop()
    await upstream.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
