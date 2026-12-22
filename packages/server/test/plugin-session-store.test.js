import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSessionStore, maskAccount } from '../plugins/session-store.js'

const PLUGIN = 'witops-core'

function withStore(fn, options = {}) {
  const store = createSessionStore({ db: null, ...options })
  try {
    return fn(store)
  } finally {
    store.stop()
  }
}

test('会话公开视图不含 token，entryOf 可取回原始凭据', () => {
  withStore((store) => {
    const session = store.create({
      userId: 'u1',
      pluginId: PLUGIN,
      account: 'zhangsan@example.com',
      token: 'tok-1',
      witopsUserId: 900,
    })
    assert.equal(JSON.stringify(session).includes('tok-1'), false)
    assert.equal(JSON.stringify(session).includes('token'), false)
    const entry = store.entryOf('u1', PLUGIN)
    assert.equal(entry.token, 'tok-1')
    assert.equal(entry.witopsUserId, 900)
    assert.equal(store.statusOf('u1', PLUGIN).handle, session.handle)
  })
})

test('同一用户重登替换旧句柄，撤销后不可解析', () => {
  withStore((store) => {
    const first = store.create({ userId: 'u1', pluginId: PLUGIN, account: 'a', token: 'tok-1' })
    const second = store.create({ userId: 'u1', pluginId: PLUGIN, account: 'a', token: 'tok-2' })
    assert.equal(store.size(), 1)
    assert.equal(store.resolve({ handle: first.handle, userId: 'u1', pluginId: PLUGIN }), null)
    assert.equal(
      store.resolve({ handle: second.handle, userId: 'u1', pluginId: PLUGIN }).token,
      'tok-2',
    )
    assert.equal(store.revoke({ handle: second.handle }), true)
    assert.equal(store.entryOf('u1', PLUGIN), null)
  })
})

test('token 持久化到 0600 文件，重启后可恢复', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-session-store-'))
  const persistFile = path.join(dir, 'local-sessions.json')
  const clock = { now: 1000 }
  try {
    withStore(
      (store) => {
        store.create({
          userId: 'u1',
          pluginId: PLUGIN,
          account: 'alice',
          token: 'tok-persist',
          witopsUserId: 900,
        })
      },
      { persistFile, now: () => clock.now },
    )
    assert.equal(fs.existsSync(persistFile), true)
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(persistFile).mode & 0o777, 0o600)
    }

    const restored = createSessionStore({ db: null, persistFile, now: () => clock.now })
    try {
      const entry = restored.entryOf('u1', PLUGIN)
      assert.equal(entry.token, 'tok-persist')
      assert.equal(entry.witopsUserId, 900)
      assert.equal(restored.statusOf('u1', PLUGIN).account, 'alice')
    } finally {
      restored.stop()
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('账号掩码只暴露首尾字符', () => {
  assert.equal(maskAccount('alice'), 'a***e')
  assert.equal(maskAccount('ab'), 'a**')
  assert.equal(maskAccount(''), '')
})
