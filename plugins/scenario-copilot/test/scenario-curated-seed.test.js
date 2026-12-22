import test from 'node:test'
import assert from 'node:assert/strict'
import { authenticate, runCuratedSeed } from '../scripts/curated-seed.mjs'

const ENV = {
  MOM_TARGET_URL: 'https://app.example.test/#/',
  MOM_USERNAME: 'demo-user',
  MOM_PASSWORD: 'test-password',
  MOM_ORG_NAME: '演示组织',
  MOM_SEED_ID: 'seed-1',
}

function mockService({ marker = '', detail = null } = {}) {
  const state = {
    marker,
    saved: 0,
  }
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : {}
    calls.push({
      url,
      path: new URL(url).pathname,
      headers: init.headers || {},
      body,
    })
    const path = new URL(url).pathname
    const ok = (data) => ({ status: 200, json: async () => ({ code: 20000, data }) })
    if (path.endsWith('/auth/login')) return ok('fixture-token')
    if (path.endsWith('/auth/findOrgList')) {
      return ok([{ id: 'org-1', name: '演示组织' }])
    }
    if (path.endsWith('/auth/switchOrg')) return ok([])
    if (path.endsWith('/seed/detail')) {
      return ok(
        detail ?? {
          id: body.id,
          name: '示例 seed',
          marker: state.marker,
        },
      )
    }
    if (path.endsWith('/seed/save')) {
      state.saved += 1
      state.marker = body.marker
      return ok(true)
    }
    return { status: 404, json: async () => ({ code: 40400, msg: 'not found' }) }
  }
  return { fetchImpl, calls, state }
}

test('curated-seed 认证：登录 → 查组织 → 切组织，token 带组织上下文', async () => {
  const { fetchImpl, calls } = mockService()
  const auth = await authenticate({ env: ENV, fetchImpl })
  assert.equal(auth.token, 'fixture-token')
  assert.equal(auth.orgId, 'org-1')
  assert.deepEqual(
    calls.map((call) => call.path),
    [
      '/appgw/common-system-service/api/auth/login',
      '/appgw/common-system-service/api/auth/findOrgList',
      '/appgw/common-system-service/api/auth/switchOrg',
    ],
  )
  assert.equal(calls[1].headers['Weareint-Token'], 'fixture-token')
  assert.deepEqual(calls[2].body, { orgId: 'org-1' })
  assert.deepEqual(calls[0].body, {
    p1: Buffer.from('demo-user', 'utf8').toString('base64'),
    p2: Buffer.from('test-password', 'utf8').toString('base64'),
  })
})

test('curated-seed 幂等修复：marker 不一致时合并原详情保存并复查', async () => {
  const { fetchImpl, calls, state } = mockService({ marker: '' })
  const lines = []
  const result = await runCuratedSeed({
    env: ENV,
    fetchImpl,
    log: (line) => lines.push(line),
  })
  assert.equal(result.seed.changed, true)
  assert.equal(state.saved, 1)
  const detailCalls = calls.filter((call) => call.path.endsWith('/seed/detail'))
  assert.ok(detailCalls.length >= 2, '保存后需要复查 seed 详情')
  const save = calls.find((call) => call.path.endsWith('/seed/save'))
  assert.equal(save.path, '/appgw/sample-service/api/seed/save')
  assert.deepEqual(save.body, {
    id: 'seed-1',
    name: '示例 seed',
    marker: 'curated-seed sample',
  })
  assert.match(lines.join('\n'), /marker 已恢复并复查通过/)
})

test('curated-seed 已达标：不保存、不调用 save（0 次写操作）', async () => {
  const { fetchImpl, calls, state } = mockService({
    marker: 'curated-seed sample',
  })
  const result = await runCuratedSeed({ env: ENV, fetchImpl, log: () => {} })
  assert.equal(result.seed.changed, false)
  assert.equal(state.saved, 0)
  assert.equal(
    calls.some((call) => call.path.endsWith('/seed/save')),
    false,
  )
})

test('curated-seed 缺省值：未配 MOM_SEED_API/MOM_SEED_ID/MOM_SEED_MARKER 时走默认 seed 接口与 demo-item-1', async () => {
  const { fetchImpl, calls } = mockService({ marker: '' })
  const env = { ...ENV }
  delete env.MOM_SEED_ID
  delete env.MOM_SEED_API
  delete env.MOM_SEED_MARKER
  const result = await runCuratedSeed({ env, fetchImpl, log: () => {} })
  assert.equal(result.seed.changed, true)
  const detail = calls.find((call) => call.path.endsWith('/seed/detail'))
  assert.equal(detail.path, '/appgw/sample-service/api/seed/detail')
  assert.deepEqual(detail.body, { id: 'demo-item-1' })
  const save = calls.find((call) => call.path.endsWith('/seed/save'))
  assert.equal(save.path, '/appgw/sample-service/api/seed/save')
  assert.deepEqual(save.body, {
    id: 'demo-item-1',
    name: '示例 seed',
    marker: 'curated-seed sample',
  })
})

test('curated-seed MOM_SEED_API 覆盖：调用自定义 seed 接口前缀（兼容首尾斜杠）', async () => {
  const { fetchImpl, calls } = mockService({ marker: '' })
  const env = { ...ENV, MOM_SEED_API: '/appgw/custom-service/api/seed/' }
  const result = await runCuratedSeed({ env, fetchImpl, log: () => {} })
  assert.equal(result.seed.changed, true)
  const detail = calls.find((call) => call.path.endsWith('/seed/detail'))
  assert.equal(detail.path, '/appgw/custom-service/api/seed/detail')
  const save = calls.find((call) => call.path.endsWith('/seed/save'))
  assert.equal(save.path, '/appgw/custom-service/api/seed/save')
})
