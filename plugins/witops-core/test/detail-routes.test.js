import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  createHarness,
  createHostTestContext,
  startHttpServer,
} from '@trellis-board/test-support/plugin-runtime.js'
import {
  createTaskRepository,
  createWitopsFixture,
  pluginConfig,
} from './fixtures/witops-fixture.js'

const PLUGIN_ID = 'witops-core'
const PLUGIN_MODULE = fileURLToPath(new URL('../index.js', import.meta.url))

async function setup({ fixtureOptions, config: configOverrides } = {}) {
  const fixture = await createWitopsFixture(fixtureOptions)
  const repo = createTaskRepository()
  const configured = configOverrides?.credentials
  const host = createHostTestContext({
    token: configured?.mode === 'token' ? configured.token : 'fixture-token',
  })
  const harness = await createHarness({
    plugins: [
      {
        id: PLUGIN_ID,
        module: PLUGIN_MODULE,
        enabled: true,
        config: pluginConfig({ baseUrl: fixture.baseUrl, ...configOverrides }),
      },
    ],
    repositories: repo.repositories,
    actorContext: host.actorContext,
    localActor: host.localActor,
    sessionResolver: host.sessionResolver,
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  return {
    fixture,
    repo,
    harness,
    http,
    async cleanup() {
      await http.close()
      await harness.cleanup()
      fs.rmSync(repo.root, { recursive: true, force: true })
      await fixture.close()
    },
  }
}

async function detail(http, query) {
  const response = await fetch(
    `${http.baseUrl}/api/plugins/${PLUGIN_ID}/item-detail?${new URLSearchParams(query)}`,
  )
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, text, json }
}

test('GET /item-detail 返回需求详情，描述与子任务可直接渲染', async () => {
  const context = await setup()
  try {
    const response = await detail(context.http, { type: '3', id: '3001' })
    assert.equal(response.status, 200)
    const item = response.json.item
    assert.equal(item.id, '3001')
    assert.equal(item.code, 'R3001')
    assert.equal(item.title, '需求 A')
    assert.equal(item.kind, 'requirement')
    assert.equal(item.kindLabel, '需求')
    assert.equal(item.status, '进行中')
    assert.match(item.description, /<p>需求整体目标<\/p>/)
    assert.deepEqual(item.attachments, [])
    assert.match(item.url, /nodeTaskDetail\/3\/3001$/)
    assert.equal(response.json.source, 'nodeTaskDetail')
    assert.match(response.json.fetchedAt, /^\d{4}-\d{2}-\d{2}T/)
    assert.equal(context.fixture.state.detailCalls, 1)

    const childIds = response.json.children.map((value) => value.id)
    assert.ok(childIds.includes('10004'), `子任务应包含 10004，实际 ${childIds.join(',')}`)
    const child = response.json.children.find((value) => value.id === '10004')
    assert.equal(child.code, 'T10004')
    assert.match(child.url, /nodeTaskDetail\/4\/10004$/)
    assert.equal(response.json.childrenError, null)
  } finally {
    await context.cleanup()
  }
})

test('GET /item-detail 返回任务详情并带上父需求归属', async () => {
  const context = await setup()
  try {
    const response = await detail(context.http, { type: '4', id: '10001' })
    assert.equal(response.status, 200)
    const item = response.json.item
    assert.equal(item.title, '列表页重构')
    assert.equal(item.kind, 'task')
    assert.equal(item.storyId, '3001')
    assert.equal(item.storyCode, 'R3001')
    assert.equal(item.module, '看板')
    assert.equal(item.iteration, '迭代 7')
    assert.match(item.description, /<h2>背景<\/h2>/)
    assert.match(item.url, /nodeTaskDetail\/4\/10001$/)
  } finally {
    await context.cleanup()
  }
})

test('统一详情缺失时回退到 story/detail 并标明来源', async () => {
  const context = await setup({ fixtureOptions: { detailMissingRemaining: 1 } })
  try {
    const response = await detail(context.http, { type: '3', id: '3001' })
    assert.equal(response.status, 200)
    assert.equal(response.json.source, 'storyDetail')
    assert.equal(response.json.item.code, 'R3001')
    assert.equal(context.fixture.state.detailCalls, 1)
  } finally {
    await context.cleanup()
  }
})

test('GET /item-detail 参数非法与任务不存在分别回 400 / 404', async () => {
  const context = await setup()
  try {
    const wrongType = await detail(context.http, { type: '1', id: '10001' })
    assert.equal(wrongType.status, 400)
    assert.match(wrongType.json.error, /type/)

    const missingId = await detail(context.http, { type: '4', id: '' })
    assert.equal(missingId.status, 400)
    assert.match(missingId.json.error, /id/)

    // type=3 的兜底 story/detail 对未知 id 也返回描述，因此用任务验证 404。
    const notFound = await detail(context.http, { type: '4', id: '999999' })
    assert.equal(notFound.status, 404)
    assert.match(notFound.json.error, /999999/)
  } finally {
    await context.cleanup()
  }
})

test('平台会话失效时回 401，面板据此提示重新登录', async () => {
  const context = await setup({
    config: { credentials: { mode: 'token', token: 'stale-token' } },
  })
  try {
    const response = await detail(context.http, { type: '4', id: '10001' })
    assert.equal(response.status, 401)
    assert.match(response.json.error, /断开|重新输入密码|统一账号重连/)
  } finally {
    await context.cleanup()
  }
})

test('平台异常时不崩，返回可读错误而不是 200', async () => {
  // 统一详情与 task/detail 都会失败，最终以 404/502 呈现，面板据此显示重试。
  const context = await setup({ fixtureOptions: { failuresRemaining: 6 } })
  try {
    const response = await detail(context.http, { type: '4', id: '10001' })
    assert.ok(response.status >= 400, `期望错误状态，实际 ${response.status}`)
    assert.equal(typeof response.json.error, 'string')
  } finally {
    await context.cleanup()
  }
})

test('面板资源白名单包含内联详情脚本与样式', async () => {
  const context = await setup()
  try {
    for (const name of [
      'app.js',
      'app.css',
      'views/detail.js',
      'detail.css',
      'sanitize-html.js',
      'link-badge.js',
      'core/state.js',
      'core/helpers.js',
      'core/events.js',
      'views/board.js',
      'views/projects.js',
      'views/dispatch.js',
      'dialogs/preview.js',
    ]) {
      const response = await fetch(`${context.http.baseUrl}/api/plugins/${PLUGIN_ID}/panel/${name}`)
      assert.equal(response.status, 200, `${name} 未注册路由`)
      assert.ok((await response.text()).length > 0)
    }
    const page = await fetch(`${context.http.baseUrl}/api/plugins/${PLUGIN_ID}/panel`).then(
      (value) => value.text(),
    )
    assert.match(page, /id="detail-dialog"/)
    assert.match(page, /panel\/sanitize-html\.js/)
    assert.match(page, /panel\/views\/detail\.js/)
    assert.match(page, /panel\/detail\.css/)
  } finally {
    await context.cleanup()
  }
})
