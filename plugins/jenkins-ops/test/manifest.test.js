import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import {
  assertManifestCapability,
  assertPluginManifest,
  readPluginManifest,
  startPluginTestContext,
} from '@trellis-board/test-support/plugin-manifest.js'

const DIR = fileURLToPath(new URL('..', import.meta.url))
const MODULE = fileURLToPath(new URL('../index.js', import.meta.url))
const MANIFEST = readPluginManifest(DIR)

test('jenkins-ops 目录名与清单 id 一致', () => {
  assertPluginManifest(MANIFEST, { pluginDir: DIR })
})

test('jenkins-ops 声明面板时必须带 panels 权限', () => {
  assertPluginManifest(MANIFEST, {
    pluginDir: DIR,
    expected: { permissions: ['panels', 'capabilities:provide', 'secrets:write'] },
  })
  assert.ok(Array.isArray(MANIFEST.panels) && MANIFEST.panels.length > 0)
})

test('jenkins-ops 通过真实清单校验与握手', async () => {
  const context = await startPluginTestContext({
    id: MANIFEST.id,
    module: MODULE,
    config: {},
    hostVersion: '0.4.24',
  })
  try {
    assert.equal(context.state.manifest.id, MANIFEST.id)
    assert.equal(context.state.manifest.apiVersion, 1)
    assert.match(context.state.manifest.version, /^\d+\.\d+\.\d+/)
    assertManifestCapability(MANIFEST, 'jenkins.ops', {
      'build.trigger': 'write',
      'jobs.list': 'read',
    })

    assert.ok(context.plugin, `${MANIFEST.id} 不在插件列表`)
    assert.equal(context.plugin.compatible, true)
    assert.equal(context.plugin.status, 'running')

    const panel = context.panels.find((item) => item.pluginId === MANIFEST.id)
    assert.ok(panel, '面板未出现在 /api/panels')
    assert.equal(panel.src, `/api/plugins/${MANIFEST.id}/panel`)
  } finally {
    await context.cleanup()
  }
})

test('内置默认 Jenkins 地址，宿主配置可覆盖', async () => {
  const context = await startPluginTestContext({
    id: MANIFEST.id,
    module: MODULE,
    config: {},
    hostVersion: '0.4.24',
  })
  try {
    const status = await context.getJson(`/api/plugins/${MANIFEST.id}/status`)
    assert.equal(status.body.baseUrl, 'http://ci.weintdata.cn')
    assert.equal(status.body.configured, true)
  } finally {
    await context.cleanup()
  }
})

test('未配置时面板可用且给出版本与配置状态', async () => {
  const context = await startPluginTestContext({
    id: MANIFEST.id,
    module: MODULE,
    config: { baseUrl: '' },
    hostVersion: '0.4.24',
  })
  try {
    const page = await context.getText(`/api/plugins/${MANIFEST.id}/panel`)
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-type') ?? '', /text\/html/)
    assert.match(page.body, /Jenkins 构建/)

    const status = await context.getJson(`/api/plugins/${MANIFEST.id}/status`)
    assert.equal(status.body.plugin, MANIFEST.id)
    assert.equal(status.body.configured, false)
    assert.equal(status.body.hasPassword, false)
    assert.match(status.body.error, /未配置 Jenkins 地址/)

    const jobs = await context.getJson(`/api/plugins/${MANIFEST.id}/jobs`)
    assert.equal(jobs.status, 400)
    assert.match(jobs.body.error, /未配置 Jenkins 地址/)
  } finally {
    await context.cleanup()
  }
})
