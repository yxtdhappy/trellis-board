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
    const bodies = new Map()
    for (const [route, type] of [
      ['/panel', 'text/html'],
      ['/core/state.js', 'javascript'],
      ['/views/tasks.js', 'javascript'],
      ['/views/curated.js', 'javascript'],
      ['/views/quality.js', 'javascript'],
      ['/views/gate.js', 'javascript'],
      ['/views/runs.js', 'javascript'],
      ['/dialogs/outline.js', 'javascript'],
      ['/dialogs/settings.js', 'javascript'],
      ['/app.js', 'javascript'],
      ['/app.css', 'text/css'],
    ]) {
      const response = await fetch(`${http.baseUrl}/api/plugins/${ID}${route}`)
      assert.equal(response.status, 200, `${route} 未返回 200`)
      assert.match(response.headers.get('content-type') || '', new RegExp(type))
      const body = await response.text()
      assert.ok(body.length > 0, `${route} 内容为空`)
      bodies.set(route, body)
    }

    // P4：运行详情必须渲染 heal / quarantine，缺数据时写明确的空态而不是 0/0/0。
    const runsView = bodies.get('/views/runs.js')
    assert.ok(runsView, '未取到 views/runs.js')
    assert.match(runsView, /run\.heal/)
    assert.match(runsView, /无 heal 记录/)
    assert.match(runsView, /heal\.applied/)
    assert.match(runsView, /heal\.rejected/)
    assert.match(runsView, /gate\?\.quarantine/)
    assert.match(runsView, /无隔离用例/)

    // 入口分离：面板必须有 Regression / Generate 两个页签，且默认落在回归入口。
    const panel = await fetch(`${http.baseUrl}/api/plugins/${ID}/panel`).then((response) =>
      response.text(),
    )
    assert.match(panel, /id="tab-regression"/)
    assert.match(panel, /id="tab-generate"/)
    assert.match(panel, /id="entry-regression"/)
    assert.match(panel, /id="entry-generate"[^>]*hidden/)
    assert.match(panel, /id="curated-outlines"/)
    // canonical pack 只能显式 opt-in：设置弹窗必须有对应输入框。
    assert.match(panel, /id="cfg-canonical-pack"/)
    // 门禁策略可配：面板必须有阈值输入与 seed 开关。
    assert.match(panel, /id="cfg-gate-generated-ratio"/)
    assert.match(panel, /id="cfg-curated-gate-min-cases"/)
    assert.match(panel, /id="cfg-gate-require-seed"/)
    // 数据隔离必须能从面板配置，而不是只能手改 plugin config。
    assert.match(panel, /id="cfg-fixtures-path"/)
    assert.match(panel, /id="cfg-allow-fixture-scripts"/)
    assert.match(panel, /views\/gate.js/)
    // Phase 2（agent-mcp）：设置里可选引擎与载体，详情页有 Healer 入口。
    assert.match(panel, /id="cfg-engine"/)
    assert.match(panel, /id="cfg-agent-label"/)
    assert.match(panel, /id="cfg-agent-e2e-dir"/)
    assert.match(panel, /id="cfg-agent-max-attempts"/)
    assert.match(panel, /id="cfg-agent-case-concurrency"/)
    assert.match(panel, /id="cfg-agent-batch-size"/)
    assert.match(panel, /id="cfg-spec-audit-regenerate"/)
    assert.match(panel, /id="cfg-playwright-config"/)
    assert.match(panel, /id="heal-failed"/)
    assert.match(runsView, /renderCasePlan/)
    assert.match(runsView, /solidify/)
    assert.match(runsView, /CASE 级进度/)
    assert.match(runsView, /\/runs\/heal/)

    const settingsView = bodies.get('/dialogs/settings.js')
    assert.ok(settingsView, '未取到 dialogs/settings.js')
    assert.match(settingsView, /cfg-engine/)
    assert.match(settingsView, /cfg-agent-label/)
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})
