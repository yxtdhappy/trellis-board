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

test('accounts-core 目录名与清单 id 一致', () => {
  assertPluginManifest(MANIFEST, { pluginDir: DIR })
})

test('accounts-core 声明 capability、面板与必要权限', () => {
  assertPluginManifest(MANIFEST, {
    pluginDir: DIR,
    expected: {
      permissions: ['panels', 'secrets:write', 'capabilities:provide'],
      provides: ['accounts.credentials'],
    },
  })
  assertManifestCapability(MANIFEST, 'accounts.credentials', {
    'accounts.list': 'read',
    'systems.list': 'read',
    'credential.resolve': 'read',
  })
})

test('accounts-core 通过真实清单启动并出现在插件列表', async () => {
  const context = await startPluginTestContext({
    id: MANIFEST.id,
    module: MODULE,
    config: {},
    hostVersion: '0.4.24',
  })
  try {
    assert.ok(context.plugin, `${MANIFEST.id} 不在插件列表`)
    assert.equal(context.plugin.status, 'running')
    assert.ok(context.panels.some((item) => item.pluginId === MANIFEST.id), '面板未注册')

    const page = await context.getText(`/api/plugins/${MANIFEST.id}/panel`)
    assert.equal(page.status, 200)
    assert.match(page.body, /统一账号/)
  } finally {
    await context.cleanup()
  }
})
