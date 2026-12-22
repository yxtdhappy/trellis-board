import test from 'node:test'
import assert from 'node:assert/strict'
import { hasFixtureAuth, resolveFixtureToken } from '../server/services/fixture-auth.js'

const TARGET = 'https://app.example.test/#/'
const LOGIN_URL = 'https://app.example.test/appgw/common-system-service/api/auth/login'
const SWITCH_ORG_URL = 'https://app.example.test/appgw/common-system-service/api/auth/switchOrg'

/** 假 fetch：按 URL 返回预设响应，并记下每次调用的 URL / header / body。 */
function fakeFetch(responses = {}) {
  const calls = []
  const impl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ url, headers: init.headers || {}, body })
    const match = Object.entries(responses).find(([key]) => url.endsWith(key))
    const payload = match ? match[1] : { code: 50000, msg: 'unexpected' }
    return { status: 200, json: async () => payload }
  }
  return { impl, calls }
}

const ACCOUNT = {
  targetUrl: TARGET,
  fixturesUsername: 'fixture-user',
  fixturesOrgId: '',
}
const SECRETS = { fixturesPassword: 'fixture-pass', fixturesToken: '' }

test('显式 fixturesToken 优先：不登录、不发任何请求', async () => {
  const { impl, calls } = fakeFetch()
  const token = await resolveFixtureToken(
    { ...ACCOUNT, fixturesOrgId: 'org-1' },
    { ...SECRETS, fixturesToken: 'explicit-token' },
    { fetchImpl: impl },
  )
  assert.equal(token, 'explicit-token')
  assert.equal(calls.length, 0)
})

test('没有 fixturesToken 时用 fixture 账号登录换 token', async () => {
  const { impl, calls } = fakeFetch({ '/auth/login': { code: 20000, data: 'login-token' } })
  const token = await resolveFixtureToken(ACCOUNT, SECRETS, { fetchImpl: impl })
  assert.equal(token, 'login-token')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, LOGIN_URL)
  // 账号密码按网关契约走 base64（p1/p2），明文不出现在请求体里。
  assert.deepEqual(calls[0].body, {
    p1: Buffer.from('fixture-user', 'utf8').toString('base64'),
    p2: Buffer.from('fixture-pass', 'utf8').toString('base64'),
  })
})

test('配置 fixturesOrgId 时登录后切组织，token 走 Weareint-Token 头', async () => {
  const { impl, calls } = fakeFetch({
    '/auth/login': { code: 20000, data: 'login-token' },
    '/auth/switchOrg': { code: 20000, data: [] },
  })
  const token = await resolveFixtureToken({ ...ACCOUNT, fixturesOrgId: 'org-1' }, SECRETS, {
    fetchImpl: impl,
  })
  assert.equal(token, 'login-token')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, SWITCH_ORG_URL)
  assert.equal(calls[1].headers['Weareint-Token'], 'login-token')
  assert.deepEqual(calls[1].body, { orgId: 'org-1' })
})

test('登录失败抛清晰错误：带账号与网关 code，不带密码与 token', async () => {
  const { impl } = fakeFetch({ '/auth/login': { code: 50000, msg: '用户名或密码错误' } })
  await assert.rejects(
    () => resolveFixtureToken(ACCOUNT, SECRETS, { fetchImpl: impl }),
    (error) => {
      assert.equal(error.code, 'fixture-login-failed')
      assert.equal(error.status, 502)
      assert.match(error.message, /fixture-user/)
      assert.match(error.message, /用户名或密码错误/)
      assert.ok(!error.message.includes('fixture-pass'))
      assert.equal(error.detail.code, 50000)
      return true
    },
  )
})

test('切组织失败抛 fixture-switch-org-failed', async () => {
  const { impl } = fakeFetch({
    '/auth/login': { code: 20000, data: 'login-token' },
    '/auth/switchOrg': { code: 50000, msg: '组织不存在' },
  })
  await assert.rejects(
    () =>
      resolveFixtureToken({ ...ACCOUNT, fixturesOrgId: 'org-404' }, SECRETS, { fetchImpl: impl }),
    (error) => {
      assert.equal(error.code, 'fixture-switch-org-failed')
      assert.match(error.message, /org-404/)
      assert.ok(!error.message.includes('login-token'))
      return true
    },
  )
})

test('既没有 fixturesToken 也没有密码时抛 fixture-credentials-missing', async () => {
  await assert.rejects(
    () => resolveFixtureToken(ACCOUNT, { fixturesPassword: '', fixturesToken: '' }),
    (error) => {
      assert.equal(error.code, 'fixture-credentials-missing')
      assert.equal(error.status, 400)
      return true
    },
  )
})

test('targetUrl 缺失时抛 fixture-auth-base-missing（不做 127.0.0.1 兜底）', async () => {
  const { impl, calls } = fakeFetch()
  await assert.rejects(
    () => resolveFixtureToken({ ...ACCOUNT, targetUrl: '' }, SECRETS, { fetchImpl: impl }),
    (error) => {
      assert.equal(error.code, 'fixture-auth-base-missing')
      return true
    },
  )
  assert.equal(calls.length, 0)
})

test('hasFixtureAuth 只在有 token 或密码时为真', () => {
  assert.equal(hasFixtureAuth({}, {}), false)
  assert.equal(hasFixtureAuth({ fixturesUsername: 'fixture-user' }, {}), false)
  assert.equal(hasFixtureAuth({}, { fixturesPassword: 'fixture-pass' }), true)
  assert.equal(hasFixtureAuth({ fixturesToken: 'explicit-token' }, {}), true)
})
