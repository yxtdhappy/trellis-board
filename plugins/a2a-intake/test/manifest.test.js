import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import {
  assertPluginHandshake,
  assertPluginManifest,
  readPluginManifest,
} from '@trellis-board/test-support/plugin-manifest.js'

const DIR = fileURLToPath(new URL('..', import.meta.url))
const MODULE = fileURLToPath(new URL('../index.js', import.meta.url))
const MANIFEST = readPluginManifest(DIR)

test('a2a-intake 清单身份与权限完整', () => {
  assertPluginManifest(MANIFEST, {
    pluginDir: DIR,
    expected: {
      permissions: ['panels', 'tasks:write', 'http:root'],
      requires: ['trellis.repositories', 'trellis.capabilities', 'trellis.projects'],
    },
  })
  assert.ok(MANIFEST.permissions.length > 0, `${MANIFEST.id} 没有声明权限`)
})

test('通过真实清单校验与握手', async () => {
  await assertPluginHandshake({ id: MANIFEST.id, module: MODULE })
})
