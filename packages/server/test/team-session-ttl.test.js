import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { DEFAULT_SESSION_TTL_HOURS, DEFAULT_SESSION_TTL_MS, parseTeamConfig } from '../config.js'
import { openDatabase } from '../database.js'
import {
  DEFAULT_SESSION_TTL_MS as AUTH_DEFAULT_SESSION_TTL_MS,
  createSession,
  createUser,
  readSession,
  revokeSession,
} from '../team/auth.js'
import { createTeamRuntime } from '../team/http.js'

const HOUR_MS = 60 * 60 * 1000
const PUBLIC_ORIGIN = 'http://127.0.0.1:4317'
const HOST = '127.0.0.1:4317'
const SILENT_LOGGER = { info() {}, warn() {}, error() {} }

function makeDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-session-ttl-'))
  const db = openDatabase({
    databaseFile: path.join(dir, 'board.sqlite'),
    importLegacyRepositories: false,
    legacyJsonImport: false,
    logger: SILENT_LOGGER,
  })
  t.after(() => {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return db
}

function request(runtime, pathname, { method = 'GET', body = null, cookie = null } = {}) {
  const { port } = runtime.address()
  const payload = body == null ? null : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const headers = { host: HOST }
    if (payload != null) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = Buffer.byteLength(payload)
    }
    if (method !== 'GET' && method !== 'HEAD') headers.origin = PUBLIC_ORIGIN
    if (cookie) headers.cookie = cookie
    const req = http.request(
      { hostname: '127.0.0.1', port, path: pathname, method, headers },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          resolve({
            status: res.statusCode,
            headers: res.headers,
            json: text ? JSON.parse(text) : null,
          })
        })
      },
    )
    req.on('error', reject)
    if (payload != null) req.write(payload)
    req.end()
  })
}

test('parseTeamConfig 默认会话有效期为 7 天，支持环境变量覆盖与范围校验', () => {
  assert.equal(DEFAULT_SESSION_TTL_HOURS, 168)
  assert.equal(DEFAULT_SESSION_TTL_MS, 7 * 24 * HOUR_MS)
  assert.equal(AUTH_DEFAULT_SESSION_TTL_MS, DEFAULT_SESSION_TTL_MS)

  const defaults = parseTeamConfig({ TRELLIS_BOARD_MODE: 'team' })
  assert.equal(defaults.sessionTtlMs, 7 * 24 * HOUR_MS)

  const overridden = parseTeamConfig({
    TRELLIS_BOARD_MODE: 'team',
    TRELLIS_BOARD_SESSION_TTL_HOURS: '24',
  })
  assert.equal(overridden.sessionTtlMs, 24 * HOUR_MS)

  for (const invalid of ['0', '-1', '1.5', '8761', 'abc']) {
    assert.throws(
      () =>
        parseTeamConfig({
          TRELLIS_BOARD_MODE: 'team',
          TRELLIS_BOARD_SESSION_TTL_HOURS: invalid,
        }),
      /TRELLIS_BOARD_SESSION_TTL_HOURS/,
    )
  }
})

test('createSession 默认创建 7 天有效期的会话', async (t) => {
  const db = makeDb(t)
  const user = await createUser(db, {
    username: 'alice',
    displayName: 'Alice',
    password: 'Password!123',
  })
  const before = Date.now()
  const session = createSession(db, {
    userId: user.id,
    request: { headers: {}, socket: { remoteAddress: '127.0.0.1' } },
  })
  const after = Date.now()
  const expiresMs = Date.parse(session.expiresAt)
  assert.ok(expiresMs >= before + DEFAULT_SESSION_TTL_MS - 1000)
  assert.ok(expiresMs <= after + DEFAULT_SESSION_TTL_MS + 1000)
})

test('readSession 按节流间隔滑动续期，节流内不重复写库，且不缩短已有过期时间', async (t) => {
  const db = makeDb(t)
  const user = await createUser(db, {
    username: 'bob',
    displayName: 'Bob',
    password: 'Password!123',
  })
  const ttlMs = 7 * 24 * HOUR_MS
  const created = createSession(db, {
    userId: user.id,
    ttlMs,
    request: { headers: {}, socket: { remoteAddress: '127.0.0.1' } },
  })
  const initialRow = db.prepare('SELECT id, last_seen_at, expires_at FROM user_session').get()
  const baseMs = Date.parse(initialRow.last_seen_at)

  // 节流窗口（5 分钟）内读取：不更新 last_seen_at 和 expires_at
  const withinThrottle = readSession(db, created.token, {
    slidingTtlMs: ttlMs,
    now: baseMs + 2 * 60 * 1000,
  })
  assert.equal(withinThrottle.expiresAt, initialRow.expires_at)
  const afterThrottleRow = db
    .prepare('SELECT last_seen_at, expires_at FROM user_session WHERE id = ?')
    .get(initialRow.id)
  assert.equal(afterThrottleRow.last_seen_at, initialRow.last_seen_at)
  assert.equal(afterThrottleRow.expires_at, initialRow.expires_at)

  // 超过 5 分钟且传入 slidingTtlMs：同步推进 last_seen_at 与 expires_at
  const activeMs = baseMs + 10 * 60 * 1000
  const slid = readSession(db, created.token, {
    slidingTtlMs: ttlMs,
    now: activeMs,
  })
  const expectedExpiresAt = new Date(activeMs + ttlMs).toISOString()
  assert.equal(slid.expiresAt, expectedExpiresAt)
  const afterSlideRow = db
    .prepare('SELECT last_seen_at, expires_at FROM user_session WHERE id = ?')
    .get(initialRow.id)
  assert.equal(afterSlideRow.last_seen_at, new Date(activeMs).toISOString())
  assert.equal(afterSlideRow.expires_at, expectedExpiresAt)

  // 未传 slidingTtlMs：只更新 last_seen_at，保持 expires_at 不变
  const laterMs = activeMs + 10 * 60 * 1000
  const noSlide = readSession(db, created.token, { now: laterMs })
  assert.equal(noSlide.expiresAt, expectedExpiresAt)
  const afterNoSlideRow = db
    .prepare('SELECT last_seen_at, expires_at FROM user_session WHERE id = ?')
    .get(initialRow.id)
  assert.equal(afterNoSlideRow.last_seen_at, new Date(laterMs).toISOString())
  assert.equal(afterNoSlideRow.expires_at, expectedExpiresAt)

  // 传入较小的 slidingTtlMs：不会把已有更长的 expires_at 缩短
  const shorterMs = laterMs + 10 * 60 * 1000
  const shorter = readSession(db, created.token, {
    slidingTtlMs: HOUR_MS,
    now: shorterMs,
  })
  assert.equal(shorter.expiresAt, expectedExpiresAt)
})

test('已过期、已撤销或已禁用用户的会话不会被滑动续期', async (t) => {
  const db = makeDb(t)
  const user = await createUser(db, {
    username: 'carol',
    displayName: 'Carol',
    password: 'Password!123',
  })
  const ttlMs = 24 * HOUR_MS
  const s1 = createSession(db, {
    userId: user.id,
    ttlMs,
    request: { headers: {}, socket: { remoteAddress: '127.0.0.1' } },
  })
  const expiredNow = Date.parse(s1.expiresAt) + 1000
  assert.equal(readSession(db, s1.token, { slidingTtlMs: ttlMs, now: expiredNow }), null)

  const s2 = createSession(db, {
    userId: user.id,
    ttlMs,
    request: { headers: {}, socket: { remoteAddress: '127.0.0.1' } },
  })
  const active = readSession(db, s2.token)
  revokeSession(db, active.sessionId)
  assert.equal(
    readSession(db, s2.token, { slidingTtlMs: ttlMs, now: Date.now() + 10 * 60 * 1000 }),
    null,
  )

  const s3 = createSession(db, {
    userId: user.id,
    ttlMs,
    request: { headers: {}, socket: { remoteAddress: '127.0.0.1' } },
  })
  db.prepare(`UPDATE user_account SET status = 'disabled' WHERE id = ?`).run(user.id)
  assert.equal(
    readSession(db, s3.token, { slidingTtlMs: ttlMs, now: Date.now() + 10 * 60 * 1000 }),
    null,
  )
})

test('HTTP 请求通过 readActor 触发滑动续期', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-session-http-'))
  const config = {
    ...parseTeamConfig({ TRELLIS_BOARD_MODE: 'team', PORT: '4317' }),
    bindHost: '127.0.0.1',
    port: 0,
    publicUrl: new URL(PUBLIC_ORIGIN),
    publicOrigin: PUBLIC_ORIGIN,
    cookieSecure: false,
    trustProxy: false,
  }
  const runtime = await createTeamRuntime({
    config,
    databaseFile: path.join(dir, 'board.sqlite'),
    dataDir: dir,
    logger: SILENT_LOGGER,
    requireAdmin: false,
    enablePolling: false,
  })
  await runtime.start()
  t.after(async () => {
    await runtime.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await createUser(runtime.db, {
    username: 'dave',
    displayName: 'Dave',
    password: 'Password!123',
  })
  const loginRes = await request(runtime, '/api/auth/login', {
    method: 'POST',
    body: { username: 'dave', password: 'Password!123' },
  })
  assert.equal(loginRes.status, 200)
  const cookiePair = String(loginRes.headers['set-cookie'][0]).split(';')[0]
  const rowBefore = runtime.db.prepare('SELECT id, expires_at FROM user_session').get()

  // 将 last_seen_at 回拨 10 分钟，并将 expires_at 回拨 1 小时以模拟老会话再次活跃
  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString()
  const shiftedExpires = new Date(Date.parse(rowBefore.expires_at) - HOUR_MS).toISOString()
  runtime.db
    .prepare('UPDATE user_session SET last_seen_at = ?, expires_at = ? WHERE id = ?')
    .run(tenMinAgo, shiftedExpires, rowBefore.id)

  const meRes = await request(runtime, '/api/auth/me', { cookie: cookiePair })
  assert.equal(meRes.status, 200)
  const rowAfter = runtime.db
    .prepare('SELECT expires_at FROM user_session WHERE id = ?')
    .get(rowBefore.id)
  assert.ok(Date.parse(rowAfter.expires_at) > Date.parse(shiftedExpires))
})
