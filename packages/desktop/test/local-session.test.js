import test from 'node:test'
import assert from 'node:assert/strict'
import { createActorContext } from '@trellis-board/server/plugins/actor-context.js'
import { createSessionStore } from '@trellis-board/server/plugins/session-store.js'
import { createLocalSessionHandler } from '../plugin-host/local-session.mjs'

const PLUGIN = 'witops-core'
const REMEMBER_KEY = 'host/witops-core-session'

function memorySecrets(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    async snapshot() {
      return new Map(map)
    },
    async set(key, value) {
      map.set(key, value)
    },
    async delete(key) {
      map.delete(key)
    },
  }
}

function fixture({
  secrets = memorySecrets(),
  autoResult = {
    status: 200,
    body: JSON.stringify({ token: 'auto-token', account: 'auto-user', userId: 901 }),
  },
} = {}) {
  const actors = createActorContext({ db: null })
  const sessions = createSessionStore({ db: null })
  const calls = []
  const actor = {
    userId: 'u1',
    user: { displayName: '本地用户' },
    systemAdmin: true,
    teams: [],
    projects: [],
    activeTeamId: null,
  }
  const forwardPanel = async (...args) => {
    calls.push(args)
    if (args[1] === 'session/auto') return autoResult
    return {
      status: 200,
      body: JSON.stringify({ token: 'witops-token', account: 'alice', userId: 900 }),
    }
  }
  const handler = createLocalSessionHandler({
    sessions,
    actors,
    actor,
    userId: 'u1',
    secretsStore: secrets,
    forwardPanel,
  })
  return { actors, sessions, calls, handler, secrets }
}

test('本地会话：登录后保存 token，GET 恢复，DELETE 清理', async () => {
  const { actors, sessions, calls, handler, secrets } = fixture()
  try {
    const opened = await handler.handle({
      pluginId: PLUGIN,
      method: 'POST',
      body: { account: 'alice', password: 'secret', remember: true },
      base: 'http://127.0.0.1:1',
    })
    assert.equal(opened.status, 200)
    assert.equal(opened.body.online, true)
    assert.equal(opened.body.account, 'a***e')
    assert.equal(opened.body.remember, true)
    assert.equal(calls.length, 1)
    assert.match(calls[0][7], /^act_/)
    assert.equal(sessions.entryOf('u1', PLUGIN).token, 'witops-token')
    assert.equal(JSON.parse(secrets.map.get(REMEMBER_KEY)).password, 'secret')

    const status = await handler.handle({ pluginId: PLUGIN, method: 'GET' })
    assert.equal(status.body.online, true)
    assert.equal(status.body.source, 'host')
    assert.equal(status.body.remember, true)

    const closed = await handler.handle({ pluginId: PLUGIN, method: 'DELETE' })
    assert.equal(closed.body.online, false)
    const loggedOut = sessions.statusOf('u1', PLUGIN)
    assert.ok(loggedOut.loggedOutAt, '退出应留下 logged-out 记录')
    assert.equal(loggedOut.online, false)
    assert.equal(secrets.map.has(REMEMBER_KEY), false)
  } finally {
    actors.stop()
    sessions.stop()
  }
})

test('本地会话：token 丢失时用记住的密码自动重登', async () => {
  const secrets = memorySecrets({
    [REMEMBER_KEY]: JSON.stringify({ account: 'alice', password: 'secret' }),
  })
  const { actors, sessions, calls, handler } = fixture({ secrets })
  try {
    const status = await handler.handle({ pluginId: PLUGIN, method: 'GET' })
    assert.equal(status.body.online, true)
    assert.equal(status.body.remember, true)
    assert.equal(calls.length, 1)
    assert.equal(sessions.entryOf('u1', PLUGIN).token, 'witops-token')
  } finally {
    actors.stop()
    sessions.stop()
  }
})

test('本地会话：没有 secrets 时不保存密码，remember 为 false', async () => {
  const { actors, sessions, handler } = fixture({ secrets: null })
  try {
    const opened = await handler.handle({
      pluginId: PLUGIN,
      method: 'POST',
      body: { account: 'alice', password: 'secret', remember: true },
      base: 'http://127.0.0.1:1',
    })
    assert.equal(opened.body.online, true)
    assert.equal(opened.body.remember, false)
    assert.equal(opened.body.rememberSupported, false)
  } finally {
    actors.stop()
    sessions.stop()
  }
})

test('本地会话：无 session 时用统一账号自动登录', async () => {
  const { actors, sessions, calls, handler } = fixture()
  try {
    const status = await handler.handle({
      pluginId: PLUGIN,
      method: 'GET',
      base: 'http://127.0.0.1:1',
    })
    assert.equal(status.body.online, true)
    assert.equal(status.body.account, 'au***er')
    assert.equal(calls.length, 1)
    assert.equal(calls[0][1], 'session/auto')
    assert.match(calls[0][7], /^act_/)
    assert.equal(sessions.entryOf('u1', PLUGIN).token, 'auto-token')
  } finally {
    actors.stop()
    sessions.stop()
  }
})

test('本地会话：统一账号不可用时保持未登录', async () => {
  const { actors, sessions, calls, handler } = fixture({
    autoResult: { status: 401, body: JSON.stringify({ error: '统一账号不可用' }) },
  })
  try {
    const status = await handler.handle({
      pluginId: PLUGIN,
      method: 'GET',
      base: 'http://127.0.0.1:1',
    })
    assert.equal(status.body.online, false)
    assert.equal(calls.length, 1)
    assert.equal(sessions.statusOf('u1', PLUGIN), null)
  } finally {
    actors.stop()
    sessions.stop()
  }
})

test('本地会话：显式退出后本次宿主不再自动登录', async () => {
  const { actors, sessions, calls, handler } = fixture()
  try {
    const first = await handler.handle({
      pluginId: PLUGIN,
      method: 'GET',
      base: 'http://127.0.0.1:1',
    })
    assert.equal(first.body.online, true)
    assert.equal(calls.length, 1)

    const closed = await handler.handle({ pluginId: PLUGIN, method: 'DELETE' })
    assert.equal(closed.body.online, false)

    const afterLogout = await handler.handle({
      pluginId: PLUGIN,
      method: 'GET',
      base: 'http://127.0.0.1:1',
    })
    assert.equal(afterLogout.body.online, false)
    assert.equal(calls.length, 1)

    const manual = await handler.handle({
      pluginId: PLUGIN,
      method: 'POST',
      body: { account: 'alice', password: 'secret', remember: false },
      base: 'http://127.0.0.1:1',
    })
    assert.equal(manual.body.online, true)
    assert.equal(calls.length, 2)
  } finally {
    actors.stop()
    sessions.stop()
  }
})

test('本地会话：失效后 GET 如实返回 invalidReason，重连一次成功并进入冷却', async () => {
  const { actors, sessions, calls, handler } = fixture()
  try {
    await handler.handle({
      pluginId: PLUGIN,
      method: 'POST',
      body: { account: 'alice', password: 'secret', remember: false },
      base: 'http://127.0.0.1:1',
    })
    handler.invalidate({ pluginId: PLUGIN, reason: 'connection-lost' })

    const invalid = await handler.handle({ pluginId: PLUGIN, method: 'GET' })
    assert.equal(invalid.body.online, false)
    assert.equal(invalid.body.invalidReason, 'connection-lost')

    const before = calls.length
    const renewed = await handler.handle({
      pluginId: PLUGIN,
      method: 'POST',
      body: { auto: true },
      base: 'http://127.0.0.1:1',
    })
    assert.equal(renewed.status, 200)
    assert.equal(renewed.body.online, true)
    assert.equal(renewed.body.invalidReason, null)
    assert.equal(calls.length, before + 1)
    assert.equal(calls.at(-1)[1], 'session/auto')

    const again = await handler.handle({
      pluginId: PLUGIN,
      method: 'POST',
      body: { auto: true },
      base: 'http://127.0.0.1:1',
    })
    assert.equal(again.status, 429)
    assert.equal(again.body.reason, 'cooldown')
    assert.equal(calls.length, before + 1, '冷却期内不应再次请求平台')
  } finally {
    actors.stop()
    sessions.stop()
  }
})

test('本地会话：显式退出后不允许一键重连', async () => {
  const { actors, sessions, handler } = fixture()
  try {
    await handler.handle({
      pluginId: PLUGIN,
      method: 'POST',
      body: { account: 'alice', password: 'secret', remember: false },
      base: 'http://127.0.0.1:1',
    })
    await handler.handle({ pluginId: PLUGIN, method: 'DELETE' })
    sessions.patch('u1', PLUGIN, { loggedOutAt: Date.now() })
    const renewed = await handler.handle({
      pluginId: PLUGIN,
      method: 'POST',
      body: { auto: true },
      base: 'http://127.0.0.1:1',
    })
    assert.equal(renewed.status, 409)
    assert.equal(renewed.body.reason, 'logged-out')
  } finally {
    actors.stop()
    sessions.stop()
  }
})

test('本地会话：重连失败保留失效原因，不会误报成功', async () => {
  const { actors, sessions, handler } = fixture({
    autoResult: {
      status: 401,
      body: JSON.stringify({ error: '统一账号密码错误', detail: { reason: 'auth-failed' } }),
    },
  })
  try {
    await handler.handle({
      pluginId: PLUGIN,
      method: 'POST',
      body: { account: 'alice', password: 'secret', remember: false },
      base: 'http://127.0.0.1:1',
    })
    handler.invalidate({ pluginId: PLUGIN, reason: 'connection-lost' })
    const renewed = await handler.handle({
      pluginId: PLUGIN,
      method: 'POST',
      body: { auto: true },
      base: 'http://127.0.0.1:1',
    })
    assert.equal(renewed.status, 401)
    assert.equal(renewed.body.invalidReason, 'auth-failed')
    const state = await handler.handle({ pluginId: PLUGIN, method: 'GET' })
    assert.equal(state.body.online, false)
    assert.equal(state.body.invalidReason, 'auth-failed')
  } finally {
    actors.stop()
    sessions.stop()
  }
})
