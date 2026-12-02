import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHarness, startHttpServer } from '@trellis-board/test-support/plugin-runtime.js'

const ID = 'scenario-copilot'
const MODULE = fileURLToPath(new URL('../index.js', import.meta.url))

test('面板资源返回 200 且非空', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-panel-'))
  const harness = await createHarness({
    plugins: [
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: { workspaceDir: dir, outlinesDir: path.join(dir, 'outlines') },
      },
    ],
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  try {
    for (const [route, type] of [
      ['/panel', 'text/html'],
      ['/core/state.js', 'javascript'],
      ['/views/tasks.js', 'javascript'],
      ['/views/runs.js', 'javascript'],
      ['/dialogs/outline.js', 'javascript'],
      ['/app.js', 'javascript'],
      ['/app.css', 'text/css'],
    ]) {
      const response = await fetch(`${http.baseUrl}/api/plugins/${ID}${route}`)
      assert.equal(response.status, 200, `${route} 未返回 200`)
      assert.match(response.headers.get('content-type') || '', new RegExp(type))
      assert.ok((await response.text()).length > 0, `${route} 内容为空`)
    }
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})
