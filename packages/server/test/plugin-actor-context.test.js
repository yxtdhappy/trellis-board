import test from 'node:test'
import assert from 'node:assert/strict'
import { createActorContext, DEFAULT_ACTOR_TTL_MS } from '../plugins/actor-context.js'

function actor(userId = 'u1') {
  return {
    userId,
    user: { displayName: '张三' },
    systemAdmin: true,
    teams: [],
    projects: [],
    activeTeamId: null,
  }
}

test('actor 引用可签发、反解，且不包含凭据', () => {
  const context = createActorContext({ db: null, now: () => 1000 })
  try {
    const payload = context.issue({ actor: actor(), pluginId: 'witops-core' })
    assert.match(payload.ref, /^act_/)
    assert.equal(payload.userId, 'u1')
    assert.equal(payload.displayName, '张三')
    assert.deepEqual(payload.teams, [])
    assert.deepEqual(payload.projects, [])
    assert.equal(payload.expiresAt - payload.issuedAt, DEFAULT_ACTOR_TTL_MS)
    assert.equal(JSON.stringify(payload).includes('password'), false)
    assert.equal(context.resolve({ ref: payload.ref, pluginId: 'witops-core' }).userId, 'u1')
  } finally {
    context.stop()
  }
})

test('actor 引用缺失、跨插件或过期一律拒绝', () => {
  const clock = { now: 1000 }
  const context = createActorContext({ db: null, now: () => clock.now })
  try {
    const payload = context.issue({ actor: actor(), pluginId: 'witops-core' })
    const denied = (error) => error.code === 1001 && error.httpStatus === 403
    assert.throws(() => context.resolve({ ref: '', pluginId: 'witops-core' }), denied)
    assert.throws(() => context.resolve({ ref: payload.ref, pluginId: 'other' }), denied)
    clock.now += DEFAULT_ACTOR_TTL_MS
    assert.throws(() => context.resolve({ ref: payload.ref, pluginId: 'witops-core' }), denied)
    assert.equal(context.size(), 0)
  } finally {
    context.stop()
  }
})

test('没有登录用户时不能签发', () => {
  const context = createActorContext({ db: null })
  try {
    assert.throws(
      () => context.issue({ actor: { userId: null }, pluginId: 'witops-core' }),
      (error) => error.code === 1001 && error.httpStatus === 401,
    )
  } finally {
    context.stop()
  }
})
