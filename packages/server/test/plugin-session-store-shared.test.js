import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSessionStore } from '../plugins/session-store.js'

const USER = 'kanyifei'
const SYSTEM = 'witops'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'session-shared-'))
}

function store(dir, options = {}) {
  return createSessionStore({ db: null, sharedDir: dir, ...options })
}

test('共享目录：两个实例看到同一会话', () => {
  const dir = tempDir()
  const a = store(dir)
  const b = store(dir)
  const created = a.create({
    userId: USER,
    system: SYSTEM,
    pluginId: 'witops-core',
    account: 'Z0328',
    token: 'token-a',
    witopsUserId: 283,
  })
  assert.equal(created.online, true)
  const seen = b.statusOf(USER, SYSTEM)
  assert.ok(seen)
  assert.equal(seen.handle, created.handle)
  assert.equal(seen.expiresAt, created.expiresAt)
  assert.equal(b.entryOf(USER, SYSTEM).token, 'token-a')
  a.stop()
  b.stop()
})

test('共享目录：一个实例标记失效，另一个立即读到且不再返回 token', () => {
  const dir = tempDir()
  const a = store(dir)
  const b = store(dir)
  a.create({
    userId: USER,
    system: SYSTEM,
    pluginId: 'witops-core',
    account: 'Z0328',
    token: 'token-a',
  })
  b.invalidate(USER, SYSTEM, 'connection-lost')
  const seen = a.statusOf(USER, SYSTEM)
  assert.equal(seen.online, false)
  assert.equal(seen.invalidReason, 'connection-lost')
  // token 保留，让插件继续得到平台的 connection-lost，面板据此提示「可重连」。
  assert.equal(a.entryOf(USER, SYSTEM).token, 'token-a')
  a.stop()
  b.stop()
})

test('共享目录：目录 mtime 未变时仍能看到其他实例的失效标记', () => {
  // 写入走 temp + rename，同一 mtime tick 内完成的写会让目录 mtime 原地不动。
  // 旧实现用 mtime 做重扫门禁，此场景下另一个实例会一直看着旧索引。
  const dir = tempDir()
  const a = store(dir)
  const b = store(dir)
  a.create({ userId: USER, system: SYSTEM, pluginId: 'witops-core', account: 'Z0328', token: 'token-a' })
  assert.equal(b.statusOf(USER, SYSTEM).online, true)
  const frozen = new Date(Date.now() - 5_000)
  fs.utimesSync(dir, frozen, frozen)

  a.invalidate(USER, SYSTEM, 'connection-lost')
  fs.utimesSync(dir, frozen, frozen)

  const seen = b.statusOf(USER, SYSTEM)
  assert.equal(seen.online, false)
  assert.equal(seen.invalidReason, 'connection-lost')
  a.stop()
  b.stop()
})

test('共享目录：显式退出后 status 标记 logged-out', () => {
  const dir = tempDir()
  const a = store(dir)
  a.create({ userId: USER, system: SYSTEM, pluginId: 'witops-core', account: 'Z0328', token: 't' })
  a.patch(USER, SYSTEM, { token: '', loggedOutAt: Date.now() })
  const seen = a.statusOf(USER, SYSTEM)
  assert.equal(seen.online, false)
  assert.ok(seen.loggedOutAt)
  a.stop()
})

test('共享目录：账号被其他用户占用时拒绝创建', () => {
  const dir = tempDir()
  const a = store(dir)
  a.create({ userId: 'u1', system: SYSTEM, pluginId: 'witops-core', account: 'Z0328', token: 't1' })
  assert.throws(
    () =>
      a.create({ userId: 'u2', system: SYSTEM, pluginId: 'witops-core', account: 'z0328', token: 't2' }),
    /已被其他用户使用/,
  )
  a.stop()
})

test('旧 local-sessions.json 迁移到共享目录，旧文件保留', () => {
  const dir = tempDir()
  const legacy = path.join(tempDir(), 'local-sessions.json')
  fs.writeFileSync(
    legacy,
    JSON.stringify({
      version: 1,
      sessions: [
        {
          handle: 'h1',
          userId: USER,
          pluginId: 'witops-core',
          account: 'Z0328',
          token: 'legacy-token',
          createdAt: Date.now(),
          lastSeenAt: Date.now(),
          expiresAt: Date.now() + 60_000,
        },
      ],
    }),
  )
  const a = store(dir)
  const imported = a.importLegacy(legacy, { systemOf: (id) => (id === 'witops-core' ? SYSTEM : id) })
  assert.equal(imported, 1)
  assert.equal(a.statusOf(USER, SYSTEM).online, true)
  assert.equal(a.entryOf(USER, SYSTEM).token, 'legacy-token')
  assert.ok(fs.existsSync(legacy), '旧文件应保留')
  a.stop()
})

test('共享会话文件权限为 0600（非 Windows）', { skip: process.platform === 'win32' }, () => {
  const dir = tempDir()
  const a = store(dir)
  a.create({ userId: USER, system: SYSTEM, pluginId: 'witops-core', account: 'Z0328', token: 't' })
  const file = fs.readdirSync(dir).find((name) => name.endsWith('.json'))
  assert.ok(file)
  assert.equal(fs.statSync(path.join(dir, file)).mode & 0o777, 0o600)
  a.stop()
})
