import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import {
  assertPluginManifest,
  readPluginManifest,
  startPluginTestContext,
} from '@trellis-board/test-support/plugin-manifest.js'

const DIR = fileURLToPath(new URL('..', import.meta.url))
const MODULE = fileURLToPath(new URL('../index.js', import.meta.url))
const MANIFEST = readPluginManifest(DIR)

test('scenario-copilot 通过清单校验并提供面板与空大纲提示', async () => {
  assertPluginManifest(MANIFEST, {
    pluginDir: DIR,
    expected: {
      permissions: ['panels', 'capabilities:provide'],
      provides: ['scenario.copilot'],
    },
  })
  assert.equal(MANIFEST.panels?.[0]?.id, MANIFEST.id)

  const context = await startPluginTestContext({
    id: MANIFEST.id,
    module: MODULE,
    config: {},
    hostVersion: '0.2.0',
  })
  try {
    assert.equal(context.state.manifest.apiVersion, 1)
    assert.deepEqual(
      context.panels.map((panel) => panel.id),
      [MANIFEST.id],
    )

    const defaults = await context.getJson(`/api/plugins/${MANIFEST.id}/defaults`)
    assert.deepEqual(defaults.body.outlines, [])

    const panel = await context.getText(`/api/plugins/${MANIFEST.id}/panel`)
    assert.equal(panel.status, 200)
    assert.match(panel.headers.get('content-type') ?? '', /text\/html/)

    const script = await context.getText(`/api/plugins/${MANIFEST.id}/app.js`)
    assert.equal(script.status, 200)
  } finally {
    await context.cleanup()
  }
})
