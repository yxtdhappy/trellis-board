import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  createHarness,
  startHttpServer,
  waitFor,
} from '@trellis-board/test-support/plugin-runtime.js'
import { appConfig, writeAppTree, writePlaywrightControl } from './fixtures/app-fixtures.js'
import { readTaskOutlineFiles, taskRequirementRef } from '../server/services/scenario.js'

const ID = 'scenario-copilot'
const MODULE = fileURLToPath(new URL('../index.js', import.meta.url))
const FAKE_ACP = fileURLToPath(
  new URL('./fixtures/fake-acp-provider/index.js', import.meta.url),
)

const OUTLINE = [
  '# 大纲 A',
  '',
  '### CASE-001 列表筛选',
  '',
  '- automatable：走页面筛选',
  '',
  '### CASE-002 双会话审批',
  '',
  '- unsupported：并发竞态',
  '',
  '### CASE-003 主观视觉',
  '',
  '- 手工：人工比对',
  '',
].join('\n')

const authedRun = {
  requirementId: '101',
  title: '需求 101',
  outline: 'outline-a.md',
  targetUrl: 'https://app.example.test/#/',
  engine: 'agent-mcp',
}

async function boot({ acpConfig = {}, overrides = {}, repositories = [] } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-agent-'))
  const tree = writeAppTree(dir)
  fs.writeFileSync(path.join(tree.outlinesDir, 'outline-a.md'), OUTLINE, 'utf8')
  const repo = path.join(dir, 'ws')
  fs.mkdirSync(path.join(repo, 'tests', 'e2e'), { recursive: true })
  const harness = await createHarness({
    plugins: [
      {
        id: 'fake-acp-provider',
        module: FAKE_ACP,
        enabled: true,
        config: acpConfig,
      },
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: appConfig({
          dir,
          ...tree,
          overrides: {
            workspaceDir: repo,
            engine: 'agent-mcp',
            agentPollIntervalMs: 1,
            agentRunTimeoutMs: 30_000,
            ...overrides,
          },
        }),
      },
    ],
    repositories,
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  const state = harness.supervisor.plugins.get(ID)
  assert.equal(state.status, 'running', `${ID} 未运行: ${state.lastError}`)
  const providerState = harness.supervisor.plugins.get('fake-acp-provider')
  assert.equal(providerState.status, 'running', `fake-acp-provider 未运行: ${providerState.lastError}`)
  return {
    dir,
    tree,
    repo,
    harness,
    http,
    async history() {
      const { history } = await fetch(
        `${http.baseUrl}/api/plugins/fake-acp-provider/history`,
      ).then((response) => response.json())
      return history
    },
    async waitRun(id, timeoutMs = 15_000) {
      let latest = null
      const reached = await waitFor(
        async () => {
          const { run } = await fetch(
            `${http.baseUrl}/api/plugins/${ID}/run?id=${id}`,
          ).then((response) => response.json())
          latest = run
          return ['succeeded', 'failed', 'experimental', 'cancelled'].includes(run?.status)
        },
        { timeoutMs, intervalMs: 30 },
      )
      assert.ok(reached, `运行 ${id} 未收尾: ${JSON.stringify(latest)}`)
      return latest
    },
    async cleanup() {
      await http.close()
      await harness.cleanup()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

test('agent-mcp runs.start：noRun=true 只生成不执行，保持 static 口径且不伪造 passed 门禁', async () => {
  const ctx = await boot()
  try {
    const response = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, noRun: true }),
    })
    assert.equal(response.status, 202)
    const { run } = await response.json()
    assert.equal(run.engine, 'agent-mcp')
    assert.equal(run.casePlan.automatable, 1)
    assert.equal(run.casePlan.unsupported, 1)
    assert.equal(run.casePlan.manual, 1)

    const final = await ctx.waitRun(run.id)
    assert.equal(final.engine, 'agent-mcp')
    // 生成运行恒为实验态（与 legacy-cli 一致）。
    assert.equal(final.status, 'experimental')
    // 只对 automatable CASE 拉起 Generator；manual/unsupported 不启动会话。
    const history = await ctx.history()
    assert.equal(history.length, 1)
    assert.match(history[0].prompt, /CASE-001/)
    assert.deepEqual(history[0].params.mcpServers.map((item) => item.name), [
      'playwright-test',
    ])
    assert.ok(history[0].params.allowedWriteGlobs.some((glob) => glob.startsWith('tests/e2e')))
    const specPath = path.join(ctx.repo, 'tests', 'e2e', 'outline-a', 'CASE-001.spec.ts')
    assert.ok(fs.existsSync(specPath), `spec 未落盘: ${specPath}`)
    assert.equal(final.solidify.state, 'pending')
    assert.equal(final.coverageBasis, 'static')
    assert.equal(final.casePlan.cases.find((item) => item.id === 'CASE-001').state, 'generated')
    assert.equal(final.casePlan.cases.find((item) => item.id === 'CASE-002').state, 'unsupported')
    assert.equal(final.casePlan.cases.find((item) => item.id === 'CASE-003').state, 'manual')
    assert.equal(final.caseResults[0].status, 'skipped')
    assert.equal(final.statePath, '')
    assert.ok(!(final.quality.reasons || []).some((item) => item.code === 'coverage-below-threshold'))
    assert.notEqual(final.quality.gate, 'passed')
    assert.ok(final.scriptHash)
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp runs.start：缺少 Playwright 时按 static/skipped 处理且 exitCode 非 0', async () => {
  const ctx = await boot({
    overrides: { playwrightBin: '/nonexistent/missing-playwright-bin' },
  })
  const origPath = process.env.PATH
  try {
    process.env.PATH = ''
    const response = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, noRun: false }),
    })
    assert.equal(response.status, 202)
    const { run } = await response.json()
    const final = await ctx.waitRun(run.id)
    assert.notEqual(final.exitCode, 0)
    assert.equal(final.coverageBasis, 'static')
    assert.equal(final.solidify.state, 'failed')
    assert.equal(final.caseResults[0].status, 'skipped')
    assert.notEqual(final.quality.gate, 'passed')
    assert.match(final.error || '', /未找到 Playwright/)
  } finally {
    process.env.PATH = origPath
    await ctx.cleanup()
  }
})

test('agent-mcp runs.start：Generator 会话失败 → 用例 failed 且运行 failed，无 spec 也算失败', async () => {
  const ctx = await boot({ acpConfig: { failGeneration: true } })
  try {
    const response = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, noRun: true }),
    })
    const { run } = await response.json()
    const final = await ctx.waitRun(run.id)
    assert.equal(final.status, 'failed')
    assert.equal(final.casePlan.cases.find((item) => item.id === 'CASE-001').state, 'failed')
    assert.equal(final.solidify.state, 'failed')
    const specPath = path.join(ctx.repo, 'tests', 'e2e', 'outline-a', 'CASE-001.spec.ts')
    assert.ok(!fs.existsSync(specPath))
    assert.match(final.error || '', /agent-mcp 固化未完成/)
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp outlines.generate：Planner 产出大纲回填 manifest 并带 CASE 标注统计', async () => {
  const ctx = await boot()
  try {
    const response = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/outlines/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Planner 大纲',
        notes: '列表筛选与审批',
        wait: true,
        engine: 'agent-mcp',
      }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.cases, 3)
    assert.deepEqual(body.annotations, {
      total: 3,
      automatable: 1,
      manual: 1,
      unsupported: 1,
      annotated: 3,
    })
    const manifest = JSON.parse(
      fs.readFileSync(path.join(ctx.tree.outlinesDir, 'outlines.manifest.json'), 'utf8'),
    )
    const entry = Object.values(manifest.outlines).find((item) => item.source === 'agent-planner')
    assert.ok(entry, 'outlines.manifest.json 未回填 agent-planner 来源')
    assert.equal(entry.contentHash.length, 64)
    const history = await ctx.history()
    assert.equal(history.length, 1)
    assert.match(history[0].prompt, /automatable \/ manual \/ unsupported/)
    assert.deepEqual(history[0].params.mcpServers.map((item) => item.name), ['playwright-test'])
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp outlines.generate：Planner 失败报大纲生成失败', async () => {
  const ctx = await boot({ acpConfig: { failPlanner: true } })
  try {
    const response = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/outlines/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '失败大纲', wait: true, engine: 'agent-mcp' }),
    })
    // 插件子进程的 PluginError 经 RPC 映射为 502，错误消息仍是 2006 语义。
    assert.equal(response.status, 502)
    const body = await response.json()
    assert.match(body.error, /大纲生成失败/)
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp runs.heal：spec-fixed 落 heal 证据并给 patchSummary，product-bug 写 PRODUCT_BUG 失败分类', async () => {
  const ctx = await boot()
  try {
    const created = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, noRun: true }),
    })
    const { run } = await created.json()
    await ctx.waitRun(run.id)
    const specPath = path.join(ctx.repo, 'tests', 'e2e', 'outline-a', 'CASE-001.spec.ts')

    const healed = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs/heal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: run.id,
        caseId: 'CASE-001',
        specPath,
        errorMessage: 'expect failed',
      }),
    })
    const healBody = await healed.text()
    assert.equal(healed.status, 200, `heal 响应: ${healBody}`)
    const result = JSON.parse(healBody)
    assert.equal(result.outcome, 'spec-fixed')
    assert.equal(result.patchSummary, '修正 locator 等待')
    const after = await fetch(
      `${ctx.http.baseUrl}/api/plugins/${ID}/run?id=${run.id}`,
    ).then((response) => response.json())
    assert.equal(after.run.heal.applied, 1)
    assert.equal(after.run.heal.outcome, 'spec-fixed')
    assert.equal(after.run.heal.patches[0].path, 'tests/e2e/outline-a/CASE-001.spec.ts')
    // spec-fixed 自动重跑验收：落一条 kind=curated 的验收运行，供 gate.js 取 curated 证据。
    assert.ok(result.curatedRunId, 'spec-fixed 未触发 curated 验收')
    const historyRuns = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/history`).then(
      (response) => response.json(),
    )
    const acceptance = (historyRuns.runs || []).find((item) => item.id === result.curatedRunId)
    assert.ok(acceptance, '未找到 curated 验收运行')
    assert.equal(acceptance.kind, 'curated')
    assert.equal(acceptance.subjectKey, after.run.stateKey)

    // Healer 只能写失败 spec。
    const history = await ctx.history()
    const healSession = history[history.length - 1]
    assert.equal(healSession.label, `heal:${run.id}:CASE-001`)
    assert.deepEqual(healSession.params.allowedWriteGlobs, [
      'tests/e2e/outline-a/CASE-001.spec.ts',
    ])
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp runs.heal：product-bug 记录 PRODUCT_BUG 分类，供建缺陷任务', async () => {
  const ctx = await boot({ acpConfig: { healOutcome: 'product-bug' } })
  try {
    const created = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, noRun: true }),
    })
    const { run } = await created.json()
    await ctx.waitRun(run.id)
    const healed = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs/heal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: run.id, caseId: 'CASE-001' }),
    })
    const result = await healed.json()
    assert.equal(result.outcome, 'product-bug')
    assert.match(result.fixmeReason, /实测 500/)
    const after = await fetch(
      `${ctx.http.baseUrl}/api/plugins/${ID}/run?id=${run.id}`,
    ).then((response) => response.json())
    assert.equal(after.run.heal.rejected, 1)
    assert.ok(
      (after.run.failures || []).some((item) => item.category === 'PRODUCT_BUG'),
      'product-bug 未写入 PRODUCT_BUG 失败分类',
    )
    const gate = await fetch(
      `${ctx.http.baseUrl}/api/plugins/${ID}/gates?subject=${encodeURIComponent(after.run.stateKey)}`,
    ).then((response) => response.json())
    const reasons = gate?.gate?.reasons || []
    assert.ok(
      reasons.some((item) => item.code === 'open-product-bug'),
      `门禁未拦截 open-product-bug: ${JSON.stringify(reasons)}`,
    )
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp 路径校验：e2e 目录或 Healer spec 落在工作目录外时直接拒绝', async () => {
  const ctx = await boot({ overrides: { agentE2eDir: '../outside' } })
  try {
    const created = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, noRun: true }),
    })
    const createdBody = await created.text()
    assert.equal(created.status, 502, `越界 e2e 目录未被拦截: ${createdBody}`)
    assert.match(createdBody, /位于工作目录内/)

    const healed = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs/heal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ specPath: '/etc/passwd.spec.ts' }),
    })
    const healedBody = await healed.text()
    assert.equal(healed.status, 400, `越界 spec 未被拦截: ${healedBody}`)
    assert.match(healedBody, /工作目录内的 spec/)
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp 取消：runs.cancel 经 acp.dispatch 停掉进行中的 Agent 会话', async () => {
  const ctx = await boot({ acpConfig: { hang: true }, overrides: { agentPollIntervalMs: 10 } })
  try {
    const created = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, noRun: true }),
    })
    const { run } = await created.json()
    const running = await waitFor(
      async () => {
        const { run: current } = await fetch(
          `${ctx.http.baseUrl}/api/plugins/${ID}/run?id=${run.id}`,
        ).then((response) => response.json())
        return current.status === 'running' && (current.casePlan?.cases || []).some(
          (item) => item.state === 'generating',
        )
      },
      { timeoutMs: 5000, intervalMs: 20 },
    )
    assert.ok(running, 'Generator 会话未进入 generating 状态')

    const cancelled = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: run.id }),
    })
    const body = await cancelled.json()
    assert.equal(body.cancelled, true)
    assert.equal(body.status, 'cancelled')

    const final = await ctx.waitRun(run.id)
    assert.equal(final.status, 'cancelled')
    // 取消必须透传到 acp.dispatch，Agent 会话不能留在 running。
    const history = await ctx.history()
    assert.equal(history[0].status, 'cancelled')
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp runs.heal：blocked 结果不写 patch、不误标产品缺陷', async () => {
  const ctx = await boot({ acpConfig: { healOutcome: 'blocked' } })
  try {
    const created = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, noRun: true }),
    })
    const { run } = await created.json()
    await ctx.waitRun(run.id)
    const healed = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs/heal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: run.id, caseId: 'CASE-001' }),
    })
    const result = await healed.json()
    assert.equal(result.outcome, 'blocked')
    assert.equal(result.patchSummary, '')
    const after = await fetch(
      `${ctx.http.baseUrl}/api/plugins/${ID}/run?id=${run.id}`,
    ).then((response) => response.json())
    assert.equal(after.run.heal.skipped, 1)
    assert.equal(after.run.heal.applied, 0)
    assert.equal(after.run.heal.patches.length, 0)
    assert.ok(!(after.run.failures || []).some((item) => item.category === 'PRODUCT_BUG'))
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp 固化验收写入 gate draft 证据（含 curated 侧）', async () => {
  const ctx = await boot()
  try {
    const created = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, noRun: false }),
    })
    const { run } = await created.json()
    const final = await ctx.waitRun(run.id)
    assert.ok(final.curatedRunId, '固化验收未生成 curated 运行')
    const gate = await waitFor(
      async () => {
        const result = await fetch(
          `${ctx.http.baseUrl}/api/plugins/${ID}/gates?subject=${encodeURIComponent(final.stateKey)}`,
        ).then((response) => response.json())
        return result?.gate && result.gate.state === 'draft' && !result.gate.derived
      },
      { timeoutMs: 5000, intervalMs: 50 },
    )
    assert.ok(gate, '固化完成后未写入 gate draft 记录')
    const gateBody = await fetch(
      `${ctx.http.baseUrl}/api/plugins/${ID}/gates?subject=${encodeURIComponent(final.stateKey)}`,
    ).then((response) => response.json())
    assert.equal(gateBody.gate.state, 'draft')
    // generated 侧证据与曲线证据：curated 侧证据挂在 artifact.curatedRunId 上，
    // 这里断言 run 自身的固化验收 id 与 gate 记录的 stateKey 归属一致。
    assert.equal(gateBody.gate.stateKey, final.stateKey)
    assert.ok(gateBody.gate.evidence?.generated, 'gate draft 缺少生成侧证据')
    assert.equal(gateBody.gate.evidence.generated.engine, 'agent-mcp')
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp runs.heal async=true 返回 202 任务号并可通过 GET /runs/heal?id 轮询结果', async () => {
  const ctx = await boot()
  try {
    const created = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, noRun: true }),
    })
    const { run } = await created.json()
    await ctx.waitRun(run.id)

    const started = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs/heal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: run.id, caseId: 'CASE-001', async: true }),
    })
    assert.equal(started.status, 202)
    const job = await started.json()
    assert.ok(job.id)

    const done = await waitFor(
      async () => {
        const res = await fetch(
          `${ctx.http.baseUrl}/api/plugins/${ID}/runs/heal?id=${encodeURIComponent(job.id)}`,
        ).then((r) => r.json())
        return res.state === 'done' ? res : null
      },
      { timeoutMs: 5000, intervalMs: 20 },
    )
    assert.ok(done, 'GET /runs/heal 未在超时内返回 done')
    const finalJob = await fetch(
      `${ctx.http.baseUrl}/api/plugins/${ID}/runs/heal?id=${encodeURIComponent(job.id)}`,
    ).then((r) => r.json())
    assert.equal(finalJob.result.outcome, 'spec-fixed')
    assert.ok(finalJob.result.patchSummary)
  } finally {
    await ctx.cleanup()
  }
})

test('门禁策略 gateRequireSeedHash=false / curatedGateMinCases 在插件 promote 时真实生效', async () => {
  const ctx = await boot({
    overrides: {
      gateRequireSeedHash: false,
      curatedGateMinCases: 1,
    },
  })
  try {
    const created = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, noRun: false }),
    })
    const { run } = await created.json()
    const final = await ctx.waitRun(run.id)
    await waitFor(
      async () => {
        const res = await fetch(
          `${ctx.http.baseUrl}/api/plugins/${ID}/gates?subject=${encodeURIComponent(final.stateKey)}`,
        ).then((r) => r.json())
        return res?.gate && !res.gate.derived
      },
      { timeoutMs: 5000, intervalMs: 30 },
    )
    const rev = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/gates/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subject: final.stateKey, actor: 'tester', requestId: 'r1' }),
    }).then((r) => r.json())
    assert.equal(rev.gate.state, 'reviewed')

    const pro = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/gates/promote`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subject: final.stateKey, actor: 'tester', requestId: 'p1' }),
    })
    assert.equal(pro.status, 200, await pro.clone().text())
    const proBody = await pro.json()
    assert.equal(proBody.gate.state, 'stable')
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp outlines.generate preview=true 不覆盖已有同名大纲且检查 PRD 覆盖度', async () => {
  const ctx = await boot()
  try {
    const existingPath = path.join(ctx.tree.outlinesDir, 'existing-outline.md')
    fs.writeFileSync(existingPath, '# 已有手工精调大纲\n\n### CASE-001 原有用例\n', 'utf8')

    const response = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/outlines/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '预览大纲',
        name: 'existing-outline.md',
        requirementText: 'AC1 列表筛选\nAC2 导出报表\nF3 审批流',
        requirementId: '99001',
        requirementCode: 'R99001',
        taskKey: 'repo::task-1',
        targetUrl: 'https://app.test/#/items',
        preview: true,
        wait: true,
        engine: 'agent-mcp',
      }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.source, 'agent-planner')
    assert.deepEqual(body.prdCoverage?.required, ['AC1', 'AC2', 'F3'])
    assert.match((body.warnings || []).join('\n'), /PRD 验收点未覆盖/)
    // 已有文件未被静默覆盖，manifest 也未写入 preview 草稿
    assert.equal(
      fs.readFileSync(existingPath, 'utf8'),
      '# 已有手工精调大纲\n\n### CASE-001 原有用例\n',
    )
    const manifestPath = path.join(ctx.tree.outlinesDir, 'outlines.manifest.json')
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      assert.equal(manifest.outlines?.['existing-outline.md'], undefined)
    }
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp outlines.generate 非数字 requirementCode 与 taskKey 准确写入 manifest', async () => {
  const ctx = await boot()
  try {
    const response = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/outlines/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '任务大纲',
        name: 'task-outline.md',
        requirementId: 'R99002',
        taskKey: 'repo::12-21-sample',
        targetUrl: 'https://app.test/#/items',
        wait: true,
        engine: 'agent-mcp',
      }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.deepEqual(body.outline.requirementIds, [])
    assert.deepEqual(body.outline.requirementCodes, ['R99002'])
    assert.deepEqual(body.outline.taskKeys, ['repo::12-21-sample'])
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp 运行存在 seed.spec.ts 时自动计算 seedHash，默认 gateRequireSeedHash=true 可晋升 stable', async () => {
  const ctx = await boot({
    overrides: {
      curatedGateMinCases: 1,
    },
  })
  try {
    const e2eDir = path.join(ctx.repo, 'tests', 'e2e')
    fs.mkdirSync(e2eDir, { recursive: true })
    fs.writeFileSync(path.join(e2eDir, 'seed.spec.ts'), '// seed v1\n', 'utf8')

    const created = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, noRun: false }),
    })
    const { run } = await created.json()
    const final = await ctx.waitRun(run.id)
    assert.ok(final.fixtures?.seedHash, '未基于 seed.spec.ts 计算 seedHash')

    await waitFor(
      async () => {
        const res = await fetch(
          `${ctx.http.baseUrl}/api/plugins/${ID}/gates?subject=${encodeURIComponent(final.stateKey)}`,
        ).then((r) => r.json())
        return res?.gate && !res.gate.derived
      },
      { timeoutMs: 5000, intervalMs: 30 },
    )
    await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/gates/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subject: final.stateKey, actor: 'tester', requestId: 'seed-r1' }),
    })
    const pro = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/gates/promote`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subject: final.stateKey, actor: 'tester', requestId: 'seed-p1' }),
    })
    assert.equal(pro.status, 200, await pro.clone().text())
    const proBody = await pro.json()
    assert.equal(proBody.gate.state, 'stable')
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp runs.resume action=cases：按真实 CASE 编号重跑（含 manual 间隔）并复用其它 spec', async () => {
  const ctx = await boot()
  try {
    const mixedOutline = [
      '# 混合用例大纲',
      '',
      '### CASE-001 手工前置',
      '- manual',
      '',
      '### CASE-002 自动用例 A',
      '- automatable',
      '',
      '### CASE-003 手工检查',
      '- manual',
      '',
      '### CASE-004 自动用例 B',
      '- automatable',
      '',
    ].join('\n')
    fs.writeFileSync(path.join(ctx.tree.outlinesDir, 'mixed.md'), mixedOutline, 'utf8')

    const first = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requirementId: '99003',
        outline: 'mixed.md',
        targetUrl: 'https://app.test/#/items',
        noRun: true,
        engine: 'agent-mcp',
      }),
    }).then((r) => r.json())
    await ctx.waitRun(first.run.id)

    const beforeHistory = await ctx.history()
    assert.equal(beforeHistory.length, 2)

    // CASE-001/003 是 manual，onlyCases:[4] 必须准确重跑 CASE-004 且复用 CASE-002
    const resumed = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs/resume`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: first.run.id,
        action: 'cases',
        caseIndexes: [4],
      }),
    })
    assert.equal(resumed.status, 200, await resumed.clone().text())
    const resumedBody = await resumed.json()
    const secondFinal = await ctx.waitRun(resumedBody.run.id)
    assert.equal(secondFinal.casePlan.cases.find((c) => c.id === 'CASE-002').state, 'reused')
    assert.equal(secondFinal.casePlan.cases.find((c) => c.id === 'CASE-004').state, 'generated')

    const afterHistory = await ctx.history()
    assert.equal(afterHistory.length, 3, '应只新增 1 次 CASE-004 生成调用')
    assert.match(afterHistory[2].label, /CASE-004/)
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp runs.resume only-failed 与 healRun：精确重跑失败 CASE、纳入 reused spec 并刷新门禁质量', async () => {
  const customDir = fs.mkdtempSync(path.join(tmpdir(), 'custom-pw-'))
  const controlFile = path.join(customDir, 'mode.json')
  const customPw = path.join(customDir, 'pw.js')
  fs.writeFileSync(controlFile, JSON.stringify({ failCase2: true }), 'utf8')
  fs.writeFileSync(
    customPw,
    `#!/usr/bin/env node
import fs from 'node:fs'
const control = JSON.parse(fs.readFileSync(${JSON.stringify(controlFile)}, 'utf8'))
const specs = process.argv.slice(2).filter((arg) => arg.endsWith('.spec.ts'))
const suites = specs.map((spec) => {
  const failed = control.failCase2 && spec.includes('CASE-002')
  const id = spec.includes('CASE-002') ? 'CASE-002' : 'CASE-001'
  return {
    title: spec,
    file: spec,
    specs: [{
      title: id + ' 检查',
      ok: !failed,
      tests: [{ results: [{ status: failed ? 'failed' : 'passed', duration: 50 }] }],
    }],
  }
})
const hasFail = suites.some((s) => !s.specs[0].ok)
process.stdout.write(JSON.stringify({ suites, stats: { expected: specs.length, unexpected: hasFail ? 1 : 0, skipped: 0 } }))
process.exitCode = hasFail ? 1 : 0
`,
    'utf8',
  )
  fs.chmodSync(customPw, 0o755)

  const ctx = await boot({
    overrides: {
      playwrightBin: customPw,
      gateRequireSeedHash: false,
      curatedGateMinCases: 1,
    },
  })
  try {
    const dualOutline = [
      '# 双用例大纲',
      '',
      '### CASE-001 用例一',
      '- automatable',
      '',
      '### CASE-002 用例二',
      '- automatable',
      '',
    ].join('\n')
    fs.writeFileSync(path.join(ctx.tree.outlinesDir, 'dual.md'), dualOutline, 'utf8')

    // 第一轮：CASE-001 通过，CASE-002 失败
    const first = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requirementId: '99004',
        outline: 'dual.md',
        targetUrl: 'https://app.test/#/items',
        noRun: false,
        engine: 'agent-mcp',
      }),
    }).then((r) => r.json())
    const firstFinal = await ctx.waitRun(first.run.id)
    assert.equal(firstFinal.status, 'failed')
    assert.equal(firstFinal.casePlan.cases.find((c) => c.id === 'CASE-002').state, 'failed')

    // only-failed：只重生成 CASE-002，CASE-001 保持 reused
    const onlyFailed = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs/resume`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: first.run.id, action: 'only-failed' }),
    })
    assert.equal(onlyFailed.status, 200, await onlyFailed.clone().text())
    const secondRun = (await onlyFailed.json()).run
    const secondFinal = await ctx.waitRun(secondRun.id)
    assert.equal(secondFinal.casePlan.cases.find((c) => c.id === 'CASE-001').state, 'reused')
    assert.equal(secondFinal.casePlan.cases.find((c) => c.id === 'CASE-002').state, 'failed')
    assert.equal(secondFinal.status, 'failed')
    assert.equal(secondFinal.quality.executionFailed, true)
    assert.notEqual(secondFinal.quality.gate, 'passed')

    const history = await ctx.history()
    assert.equal(history.length, 3, 'only-failed 应只新拉起 1 次 CASE-002')
    assert.match(history[2].label, /CASE-002/)

    // 切换 Playwright 为通过，调用 healRun 修第二轮失败的 CASE-002：
    // 验证既重跑 reused 的 CASE-001 + CASE-002（2 条），也刷新 run.quality.gate='passed' 从而通过 gates/review
    fs.writeFileSync(controlFile, JSON.stringify({ failCase2: false }), 'utf8')
    const healed = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs/heal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: secondFinal.id, caseId: 'CASE-002' }),
    })
    assert.equal(healed.status, 200, await healed.clone().text())
    const healedFinal = await fetch(
      `${ctx.http.baseUrl}/api/plugins/${ID}/run?id=${secondFinal.id}`,
    ).then((r) => r.json())
    assert.equal(healedFinal.run.caseResults.length, 2, 'heal 重跑应包含 reused 的 CASE-001')
    assert.equal(healedFinal.run.quality.gate, 'passed', 'heal 后应重算 run.quality')

    const rev = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/gates/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subject: secondFinal.stateKey, actor: 'tester', requestId: 'heal-rev' }),
    })
    assert.equal(rev.status, 200, await rev.clone().text())
    const revBody = await rev.json()
    assert.equal(revBody.gate.state, 'reviewed')
  } finally {
    await ctx.cleanup()
    fs.rmSync(customDir, { recursive: true, force: true })
  }
})

test('outlines.list 忽略 .planner-draft-* 等隐藏草稿文件', async () => {
  const ctx = await boot()
  try {
    fs.writeFileSync(
      path.join(ctx.tree.outlinesDir, '.planner-draft-1234.md'),
      '# 草稿\n\n### CASE-001 x\n',
      'utf8',
    )
    const { outlines } = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/outlines`).then((r) =>
      r.json(),
    )
    assert.ok(!outlines.some((item) => item.name.startsWith('.')))
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp stage=generate 暂停后 runs.resume next 续跑 execute 并固化，regenerate 全量重生成', async () => {
  const ctx = await boot()
  try {
    const genRes = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, stage: 'generate', noRun: false }),
    })
    assert.equal(genRes.status, 202)
    const { run } = await genRes.json()
    let pausedRun = null
    await waitFor(
      async () => {
        const res = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/run?id=${run.id}`).then((r) =>
          r.json(),
        )
        pausedRun = res.run
        return res.run?.status === 'paused'
      },
      { timeoutMs: 10_000, intervalMs: 30 },
    )
    assert.equal(pausedRun.paused, true)
    assert.equal(pausedRun.nextStage, 'execute')
    assert.equal(pausedRun.coverageBasis, 'static')
    assert.equal(pausedRun.statePath, '')

    // next：直接复用已生成的 spec 进 execute，不再调 Generator
    const nextRes = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs/resume`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: run.id, action: 'next' }),
    })
    assert.equal(nextRes.status, 200, await nextRes.clone().text())
    const nextBody = await nextRes.json()
    const nextFinal = await ctx.waitRun(nextBody.run.id)
    assert.equal(nextFinal.coverageBasis, 'executed')
    assert.equal(nextFinal.solidify.state, 'solidified')
    assert.equal((await ctx.history()).length, 1, 'next 续跑 execute 不应再次拉起 Generator')

    // regenerate：即使 spec 已在磁盘上，也要重新拉起 Generator 全量重生成
    const regenRes = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs/resume`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: nextFinal.id, action: 'regenerate' }),
    })
    assert.equal(regenRes.status, 200, await regenRes.clone().text())
    const regenBody = await regenRes.json()
    const regenFinal = await ctx.waitRun(regenBody.run.id)
    assert.equal(regenFinal.solidify.state, 'solidified')
    assert.equal((await ctx.history()).length, 2, 'regenerate 应重新拉起 Generator')
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp taskKey 自动读取任务 prd.md 与 R 码反推、落盘 prdCoverage，且缺 CLI 时无 engine 参数自动走 agent-mcp', async () => {
  const repoDir = fs.mkdtempSync(path.join(tmpdir(), 'trellis-prd-repo-'))
  const taskDir = path.join(repoDir, '.trellis', 'tasks', '12-21-R99100-panel-prd')
  fs.mkdirSync(taskDir, { recursive: true })
  fs.writeFileSync(
    path.join(taskDir, 'task.json'),
    JSON.stringify({
      title: 'R99100 任务面板自动读 PRD',
      status: 'in_progress',
      meta: { requirementId: '99100', route: '#/panel-prd' },
    }),
  )
  fs.writeFileSync(
    path.join(taskDir, 'prd.md'),
    '# 需求\n\n- [ ] AC1：新建校验\n- [ ] AC2：编辑回显\n- [ ] F1：导出检查\n',
  )

  const ctx = await boot({
    overrides: { engine: 'legacy-cli', scenarioRoot: '/nonexistent-cli' },
    repositories: [{ id: 'demo-repo', name: 'demo-repo', path: repoDir }],
  })
  try {
    // 即使默认引擎是 legacy-cli 且无 CLI，检测到 acp.dispatch 在线就应显示生成大纲入口并给出 outlineEngine='agent-mcp'
    const defaults = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/defaults`).then((r) =>
      r.json(),
    )
    assert.equal(defaults.canGenerateOutline, true)
    assert.equal(defaults.outlineEngine, 'agent-mcp')

    const settings = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/settings`).then((r) =>
      r.json(),
    )
    assert.equal(settings.values.engine, 'legacy-cli')
    assert.equal(settings.effective.engine, 'agent-mcp')
    assert.equal(settings.effective.canGenerateOutline, true)

    // GET /tasks 从标题 / 目录名反推 R 码需求编号
    const tasksRes = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/tasks`).then((r) =>
      r.json(),
    )
    assert.equal(tasksRes.tasks[0]?.requirementCode, 'R99100')

    // 模拟面板不手传 engine、不传 requirementText：仅传 taskKey 应自动切到 agent-mcp（不报 2005 缺 CLI）并反推 R99100
    const genRes = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/outlines/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        taskKey: 'demo-repo::12-21-R99100-panel-prd',
        name: 'panel-prd.md',
        targetUrl: 'https://app.test/#/panel-prd',
        wait: true,
      }),
    })
    assert.equal(genRes.status, 200, await genRes.clone().text())
    const genBody = await genRes.json()
    assert.equal(genBody.source, 'agent-planner')
    assert.deepEqual(genBody.prdCoverage?.required, ['AC1', 'AC2', 'F1'])
    assert.equal(genBody.outline?.prdCoverage?.required?.length, 3)

    const manifest = JSON.parse(
      fs.readFileSync(path.join(ctx.tree.outlinesDir, 'outlines.manifest.json'), 'utf8'),
    )
    assert.deepEqual(manifest.outlines['panel-prd.md']?.prdCoverage?.required, ['AC1', 'AC2', 'F1'])
    assert.deepEqual(manifest.outlines['panel-prd.md']?.requirementIds, ['99100'])
    assert.deepEqual(manifest.outlines['panel-prd.md']?.requirementCodes, ['R99100'])
    assert.equal(manifest.outlines['panel-prd.md']?.route, '#/panel-prd')

    // 面板发 /runs 不传 engine 且无 CLI 时，也应自动回退到 agent-mcp（不报 2001 缺 CLI）
    const runRes = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        taskKey: 'demo-repo::12-21-R99100-panel-prd',
        outline: 'panel-prd.md',
        targetUrl: 'https://app.test/#/panel-prd',
        noRun: true,
      }),
    })
    assert.equal(runRes.status, 202, await runRes.clone().text())
    const { run } = await runRes.json()
    assert.equal(run.engine, 'agent-mcp')
    const finalRun = await ctx.waitRun(run.id)
    assert.equal(finalRun.engine, 'agent-mcp')
  } finally {
    await ctx.cleanup()
    fs.rmSync(repoDir, { recursive: true, force: true })
  }
})

test('readTaskOutlineFiles 拦截 ../../ 路径逃逸，taskRequirementRef 从标题与目录回退抽取 R 码', () => {
  const repoDir = fs.mkdtempSync(path.join(tmpdir(), 'trellis-traversal-'))
  try {
    const okDir = path.join(repoDir, '.trellis', 'tasks', '12-21-safe')
    const outsideDir = path.join(repoDir, 'outside')
    fs.mkdirSync(okDir, { recursive: true })
    fs.mkdirSync(outsideDir, { recursive: true })
    fs.writeFileSync(path.join(okDir, 'prd.md'), 'AC1 正常任务 PRD', 'utf8')
    fs.writeFileSync(path.join(outsideDir, 'prd.md'), 'AC999 越界绝密内容', 'utf8')

    const safeText = readTaskOutlineFiles(repoDir, '12-21-safe', { title: '安全任务' })
    assert.match(safeText, /AC1 正常任务 PRD/)

    const escapedText = readTaskOutlineFiles(repoDir, '../../outside', { title: '越界尝试' })
    assert.doesNotMatch(escapedText, /AC999 越界绝密内容/)

    assert.deepEqual(
      taskRequirementRef({
        title: '【任务】筛选优化',
        relativeDir: '12-21-R35999-filter',
        meta: {},
      }),
      { requirementId: '', requirementCode: 'R35999' },
    )
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true })
  }
})

test('probeAcpDispatch 失败后启用 30s 负缓存，连续调用 defaults/settings 不重复探测', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-neg-cache-'))
  const tree = writeAppTree(dir)
  const failingAcpDir = path.join(dir, 'failing-acp')
  fs.mkdirSync(failingAcpDir, { recursive: true })
  fs.writeFileSync(
    path.join(failingAcpDir, 'plugin.json'),
    JSON.stringify({
      id: 'failing-acp',
      name: 'failing-acp',
      version: '1.0.0',
      apiVersion: 1,
      permissions: ['capabilities:provide', 'http:route'],
      provides: [
        {
          name: 'acp.dispatch',
          version: '1.0.0',
          methods: {
            'status.get': { access: 'read' },
            'runs.start': { access: 'write' },
            'runs.get': { access: 'read' },
            'runs.cancel': { access: 'write' },
          },
        },
      ],
    }),
  )
  const failingAcpPath = path.join(failingAcpDir, 'index.js')
  fs.writeFileSync(
    failingAcpPath,
    `import { createPlugin } from ${JSON.stringify(
      pathToFileURL(
        fileURLToPath(new URL('../../../packages/server/plugins/sdk.js', import.meta.url)),
      ).href,
    )}
export default createPlugin({
  name: 'failing-acp',
  version: '1.0.0',
  apiVersion: 1,
  permissions: ['capabilities:provide', 'http:route'],
  async onStart(ctx) {
    let statusCalls = 0
    ctx.capabilities.register('acp.dispatch', {
      'status.get': async () => {
        statusCalls += 1
        throw new Error('acp offline')
      },
      'runs.start': async () => ({}),
      'runs.get': async () => ({}),
      'runs.cancel': async () => ({}),
    })
    ctx.http.route('GET', '/count', async () => ({ statusCalls }))
  },
})
`,
  )
  const harness = await createHarness({
    plugins: [
      { id: 'failing-acp', module: failingAcpPath, enabled: true, config: {} },
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: appConfig({
          dir,
          ...tree,
          overrides: {
            workspaceDir: dir,
            engine: 'legacy-cli',
            scenarioRoot: '/nonexistent-cli',
          },
        }),
      },
    ],
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  try {
    const d1 = await fetch(`${http.baseUrl}/api/plugins/${ID}/defaults`).then((r) => r.json())
    const d2 = await fetch(`${http.baseUrl}/api/plugins/${ID}/defaults`).then((r) => r.json())
    const s1 = await fetch(`${http.baseUrl}/api/plugins/${ID}/settings`).then((r) => r.json())
    assert.equal(d1.canGenerateOutline, false)
    assert.equal(d2.canGenerateOutline, false)
    assert.equal(s1.effective.canGenerateOutline, false)
    const { statusCalls } = await fetch(`${http.baseUrl}/api/plugins/failing-acp/count`).then(
      (r) => r.json(),
    )
    assert.equal(statusCalls, 1, '连续查询 defaults/settings 应命中 30s 负缓存，只探测一次')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('agent-mcp Generator 识别 product-bug 提前退出：不浪费第 2 次重试并透传探索观察', async () => {
  const ctx = await boot({
    acpConfig: { generatorOutcome: 'product-bug' },
    overrides: { agentMaxGenerateAttempts: 2 },
  })
  try {
    const outlineWithObs = [
      '# 带探索观察的大纲',
      '',
      '## 探索观察',
      '- 对话框选择器 `.weint-dialog.dialog-active`',
      '',
      '### CASE-001 名称超长提示',
      '- automatable',
      '',
    ].join('\n')
    fs.writeFileSync(path.join(ctx.tree.outlinesDir, 'obs.md'), outlineWithObs, 'utf8')

    const res = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...authedRun,
        outline: 'obs.md',
        noRun: true,
      }),
    })
    assert.equal(res.status, 202)
    const { run } = await res.json()
    const final = await ctx.waitRun(run.id)

    const history = await ctx.history()
    assert.equal(history.length, 1, 'product-bug 提前退出后不应浪费第 2 次 attempt 重试')
    assert.match(history[0].prompt, /\.weint-dialog\.dialog-active/)
    assert.equal(final.casePlan.cases[0].state, 'blocked')
    assert.match(final.casePlan.cases[0].error, /maxlength 截断/)
    assert.ok(
      (final.failures || []).some((item) => item.category === 'PRODUCT_BUG' && item.stepId === 'CASE-001'),
    )
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp Generator 部分 CASE 阻塞（blocked）时为合法终态：solidify=blocked 且 run 成功', async () => {
  const ctx = await boot({
    acpConfig: { generatorOutcomeByCase: { 'CASE-002': 'precondition-unmet' } },
    overrides: { agentMaxGenerateAttempts: 1 },
  })
  try {
    const mixedOutline = [
      '# 混合终态大纲',
      '',
      '### CASE-001 列表筛选',
      '- automatable',
      '',
      '### CASE-002 分页翻页',
      '- automatable',
      '',
      '### CASE-003 编辑弹窗',
      '- automatable',
      '',
    ].join('\n')
    fs.writeFileSync(path.join(ctx.tree.outlinesDir, 'mixed.md'), mixedOutline, 'utf8')

    const res = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'mixed.md' }),
    })
    assert.equal(res.status, 202)
    const { run } = await res.json()
    const final = await ctx.waitRun(run.id)

    const states = Object.fromEntries(
      (final.casePlan?.cases || []).map((item) => [item.id, item.state]),
    )
    assert.deepEqual(states, {
      'CASE-001': 'generated',
      'CASE-002': 'blocked',
      'CASE-003': 'generated',
    })
    // blocked 是取证终态，不是失败：不写 failed，也不该让整次 run 失败。
    // Generator 的 run 恒为 experimental（验收看 curated），关键是 exitCode=0、无 error。
    assert.equal(final.status, 'experimental')
    assert.equal(final.exitCode, 0)
    assert.equal(final.solidify.state, 'blocked')
    assert.deepEqual(final.solidify.blockedCases, ['CASE-002'])
    assert.equal(final.error, null)
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp 大纲用例正文变化时 .case-hashes.json 自动失效旧 spec，支持 caseConcurrency=2 并发生成', async () => {
  const ctx = await boot()
  try {
    const outlineFile = path.join(ctx.tree.outlinesDir, 'evolving.md')
    fs.writeFileSync(
      outlineFile,
      [
        '# 演化大纲',
        '',
        '### CASE-001 列表查看',
        '- automatable',
        '1. 打开页面',
        '',
        '### CASE-002 关键字查询',
        '- automatable',
        '1. 输入关键字查询',
        '',
      ].join('\n'),
      'utf8',
    )
    const r1 = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'evolving.md', noRun: true, caseConcurrency: 2 }),
    }).then((r) => r.json())
    const f1 = await ctx.waitRun(r1.run.id)
    assert.equal(f1.casePlan.cases.every((c) => c.state === 'generated'), true)
    assert.equal((await ctx.history()).length, 2)

    // 修改 CASE-002 正文但保持 CASE-001 不变，再 resume：CASE-001 应复用，CASE-002 应重新生成
    fs.writeFileSync(
      outlineFile,
      [
        '# 演化大纲',
        '',
        '### CASE-001 列表查看',
        '- automatable',
        '1. 打开页面',
        '',
        '### CASE-002 关键字查询',
        '- automatable',
        '1. 输入关键字查询并验证筛选重置',
        '',
      ].join('\n'),
      'utf8',
    )
    const r2 = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'evolving.md', noRun: true, resume: true }),
    }).then((r) => r.json())
    const f2 = await ctx.waitRun(r2.run.id)
    assert.equal(f2.casePlan.cases.find((c) => c.id === 'CASE-001').state, 'reused')
    assert.equal(f2.casePlan.cases.find((c) => c.id === 'CASE-002').state, 'generated')
    const history = await ctx.history()
    assert.equal(history.length, 3, '仅变动后的 CASE-002 应重新拉起 Generator')
    assert.match(history[2].label, /CASE-002/)
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp batchSize=3 + caseConcurrency=2：5 用例按 AC 组压缩成 2 次 ACP 会话且独立处理 blocked', async () => {
  const ctx = await boot({
    acpConfig: { generatorOutcomeByCase: { 'CASE-004': 'precondition-unmet' } },
    overrides: { agentBatchSize: 3, agentCaseConcurrency: 2, agentMaxGenerateAttempts: 1 },
  })
  try {
    const batchOutline = [
      '# 批量分组大纲',
      '',
      '### CASE-001 [AC1] 列表展示',
      '- automatable',
      '',
      '### CASE-002 [AC1] 关键字查询',
      '- automatable',
      '',
      '### CASE-003 [AC1] 重置按钮',
      '- automatable',
      '',
      '### CASE-004 [AC2] 分页切换',
      '- automatable',
      '',
      '### CASE-005 [AC2] 页码输入',
      '- automatable',
      '',
    ].join('\n')
    fs.writeFileSync(path.join(ctx.tree.outlinesDir, 'batch-ac.md'), batchOutline, 'utf8')

    const res = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'batch-ac.md', noRun: false }),
    })
    assert.equal(res.status, 202, await res.clone().text())
    const { run } = await res.json()
    const final = await ctx.waitRun(run.id)

    const history = await ctx.history()
    assert.equal(history.length, 2, 'AC1(3条) 与 AC2(2条) 应仅拉起 2 次批量 ACP 会话')

    const states = Object.fromEntries(
      (final.casePlan?.cases || []).map((item) => [item.id, item.state]),
    )
    assert.deepEqual(states, {
      'CASE-001': 'generated',
      'CASE-002': 'generated',
      'CASE-003': 'generated',
      'CASE-004': 'blocked',
      'CASE-005': 'generated',
    })
    assert.equal(final.exitCode, 0)
    assert.equal(final.solidify.state, 'blocked')
    assert.deepEqual(final.solidify.blockedCases, ['CASE-004'])
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp run 级 caseConcurrency/batchSize 入参不会被丢弃，落盘进 run.input 并生效', async () => {
  const ctx = await boot({ overrides: { agentMaxGenerateAttempts: 1 } })
  try {
    // 大纲只有一条 AC 组，但带 4 个 CASE —— 只有真的按 run 级 batchSize=4 打包，
    // ACP 会话数才会是 1（默认 batchSize=1 时为 4）。
    fs.writeFileSync(
      path.join(ctx.tree.outlinesDir, 'run-level.md'),
      [
        '# run 级入参大纲',
        '',
        '### CASE-001 [AC1] 列表',
        '- automatable',
        '',
        '### CASE-002 [AC1] 搜索',
        '- automatable',
        '',
        '### CASE-003 [AC1] 重置',
        '- automatable',
        '',
        '### CASE-004 [AC1] 分页',
        '- automatable',
        '',
      ].join('\n'),
      'utf8',
    )

    const res = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'run-level.md', batchSize: 4, caseConcurrency: 2 }),
    })
    assert.equal(res.status, 202, await res.clone().text())
    const { run } = await res.json()
    const final = await ctx.waitRun(run.id)

    const history = await ctx.history()
    assert.equal(history.length, 1, 'run 级 batchSize=4 应把 4 个 AC1 用例压成 1 次 ACP 会话')
    assert.equal(history[0].prompt.includes('CASE-004'), true, '批量提示词应包含最后一个 CASE')

    const states = Object.fromEntries((final.casePlan?.cases || []).map((c) => [c.id, c.state]))
    assert.deepEqual(states, {
      'CASE-001': 'generated',
      'CASE-002': 'generated',
      'CASE-003': 'generated',
      'CASE-004': 'generated',
    })
    assert.equal(final.exitCode, 0)
    assert.equal(final.solidify.state, 'solidified')
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp 验收：test.fixme 的 spec 记 skipped，不拉低覆盖率（覆盖率分母排除 skipped）', async () => {
  const ctx = await boot({ overrides: { agentMaxGenerateAttempts: 1 } })
  try {
    const outline = [
      '# 验收覆盖率大纲',
      '',
      '### CASE-001 列表展示',
      '- automatable',
      '',
      '### CASE-002 名称重复按字段提示',
      '- automatable',
      '',
    ].join('\n')
    fs.writeFileSync(path.join(ctx.tree.outlinesDir, 'cov.md'), outline, 'utf8')
    // CASE-002 的 spec 落盘为 test.fixme（模拟 Generator 取证后固化），Playwright 对它报 skipped。
    writePlaywrightControl(path.join(ctx.repo, 'tests', 'e2e'), {
      skipFiles: ['CASE-002.spec.ts'],
    })
    const res = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'cov.md', noRun: false }),
    })
    assert.equal(res.status, 202, await res.clone().text())
    const { run } = await res.json()
    const final = await ctx.waitRun(run.id)
    // 静态校验结果应挂到 run 上，而不是只打一行日志。
    assert.ok(Array.isArray(final.specAudit), 'run 应带 specAudit 数组')

    // caseResults 里 fixme 的 spec 必须记 skipped，而不是 ok:true 冒充 passed。
    const byFile = Object.fromEntries(
      (final.caseResults || []).map((item) => [path.basename(item.file || ''), item.status]),
    )
    assert.equal(byFile['CASE-002.spec.ts'], 'skipped')
    assert.equal(byFile['CASE-001.spec.ts'], 'passed')

    // 覆盖率分母排除 skipped：只剩 CASE-001 参与统计，因此 100% 且 passed=true。
    const statePath = final.statePath
    assert.ok(statePath, '实际执行后应写出 coverage 状态文件')
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    assert.equal(state.coverage.ratio, 1)
    assert.equal(state.coverage.passed, true)
    // 每个 spec 文件有 2 条用例（假 Playwright 固定输出），CASE-002 跳过 → skipped=2。
    assert.equal(state.coverage.skipped, 2)
    assert.ok(
      !(final.quality?.reasons || []).some((item) => item.code === 'coverage-below-threshold'),
      'skipped 不应被当成覆盖率不达标',
    )
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp resume 复用 spec 时从 test.fixme 恢复 blocked 状态与 PRODUCT_BUG 证据', async () => {
  const ctx = await boot({ overrides: { agentMaxGenerateAttempts: 1 } })
  try {
    const outline = [
      '# resume 证据恢复大纲',
      '',
      '### CASE-001 列表展示',
      '- automatable',
      '',
      '### CASE-002 名称重复按字段提示',
      '- automatable',
      '',
    ].join('\n')
    fs.writeFileSync(path.join(ctx.tree.outlinesDir, 'revive.md'), outline, 'utf8')
    const first = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'revive.md', noRun: true }),
    }).then((r) => r.json())
    const f1 = await ctx.waitRun(first.run.id)
    const caseDir = path.dirname(
      f1.casePlan.cases.find((item) => item.id === 'CASE-002').specPath,
    )
    // 模拟上一轮把 CASE-002 固化成 test.fixme(PRODUCT_BUG: ...) 后中断（无 hash 记录）。
    fs.writeFileSync(
      path.join(caseDir, 'CASE-002.spec.ts'),
      [
        "import { test } from '@playwright/test'",
        "test.fixme('CASE-002 名称重复 - PRODUCT_BUG: 重复提示仅全局 toast，无字段级错误', async () => {})",
        '',
      ].join('\n'),
      'utf8',
    )
    const hashesPath = path.join(caseDir, '.case-hashes.json')
    if (fs.existsSync(hashesPath)) {
      const hashes = JSON.parse(fs.readFileSync(hashesPath, 'utf8'))
      delete hashes['CASE-002']
      fs.writeFileSync(hashesPath, JSON.stringify(hashes, null, 2), 'utf8')
    }
    writePlaywrightControl(path.join(ctx.repo, 'tests', 'e2e'), {
      skipFiles: ['CASE-002.spec.ts'],
    })

    const second = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'revive.md', noRun: false, resume: true }),
    }).then((r) => r.json())
    const f2 = await ctx.waitRun(second.run.id)

    assert.equal(f2.casePlan.cases.find((item) => item.id === 'CASE-002').state, 'blocked')
    assert.match(f2.casePlan.cases.find((item) => item.id === 'CASE-002').error, /重复提示仅全局 toast/)
    const bug = (f2.failures || []).find(
      (item) => item.category === 'PRODUCT_BUG' && item.stepId === 'CASE-002',
    )
    assert.ok(bug, 'RESUME 后 PRODUCT_BUG 证据不能丢')
    assert.match(bug.reason, /重复提示仅全局 toast/)
    assert.equal(f2.solidify.state, 'blocked')
    assert.deepEqual(f2.solidify.blockedCases, ['CASE-002'])
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp 生成 spec 命中静态校验时作为 spec-audit 告警透出到 run 与 quality', async () => {
  const badSpec = [
    "import { test } from '@playwright/test'",
    'test(\'CASE-001 分类保存\', async ({ page }) => {',
    "  const dialog = page.locator('#weint-dialog-right')",
    "  const item = dialog.locator('.ant-form-item').filter({ has: dialog.locator('input') })",
    "  await page.locator('input').fill('E2E_AUDIT_LITERAL')",
    '})',
  ].join('\n')
  const ctx = await boot({
    acpConfig: { generatorSpecSource: badSpec },
    overrides: { agentMaxGenerateAttempts: 1 },
  })
  try {
    const outline = ['# 静态校验大纲', '', '### CASE-001 分类保存', '- automatable', ''].join('\n')
    fs.writeFileSync(path.join(ctx.tree.outlinesDir, 'audit.md'), outline, 'utf8')
    writePlaywrightControl(path.join(ctx.repo, 'tests', 'e2e'), {})
    const res = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'audit.md', noRun: false }),
    })
    assert.equal(res.status, 202, await res.clone().text())
    const { run } = await res.json()
    const final = await ctx.waitRun(run.id)

    const found = final.specAudit || []
    assert.ok(
      found.some((item) => item.rule === 'filter-scope'),
      `应命中 filter-scope: ${JSON.stringify(found)}`,
    )
    assert.ok(
      (final.quality?.reasons || []).some((item) => item.code === 'spec-audit'),
      'quality.reasons 应包含 spec-audit warn',
    )
    assert.match(final.logs, /spec 静态校验命中/)
  } finally {
    await ctx.cleanup()
  }
})

test('specAuditRegenerate=true：命中静态校验的 spec 被打回重生成并消耗全部 attempt', async () => {
  const badSpec = [
    "import { test } from '@playwright/test'",
    "test('CASE-001 分类保存', async ({ page }) => {",
    "  const dialog = page.locator('#weint-dialog-right')",
    "  const item = dialog.locator('.ant-form-item').filter({ has: dialog.locator('input') })",
    '})',
  ].join('\n')
  const ctx = await boot({
    acpConfig: { generatorSpecSource: badSpec },
    overrides: { agentMaxGenerateAttempts: 2, specAuditRegenerate: true },
  })
  try {
    const outline = ['# 打回大纲', '', '### CASE-001 分类保存', '- automatable', ''].join('\n')
    fs.writeFileSync(path.join(ctx.tree.outlinesDir, 'regen.md'), outline, 'utf8')
    writePlaywrightControl(path.join(ctx.repo, 'tests', 'e2e'), {})
    const res = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'regen.md', noRun: true }),
    }).then((r) => r.json())
    const final = await ctx.waitRun(res.run.id)

    // 每次 attempt 都被静态校验打回：共 2 次会话，用例最终 failed 并带回校验摘要。
    assert.equal((await ctx.history()).length, 2, '两次 attempt 都应尝试生成')
    const planCase = final.casePlan.cases[0]
    assert.equal(planCase.state, 'failed')
    assert.match(planCase.error, /filter-scope/)
  } finally {
    await ctx.cleanup()
  }
})

test('默认引擎已切为 agent-mcp：不传 engine 时 defaults/settings/runs 自动走 agent-mcp', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-default-engine-'))
  const tree = writeAppTree(dir)
  fs.writeFileSync(path.join(tree.outlinesDir, 'outline-a.md'), OUTLINE, 'utf8')
  const repo = path.join(dir, 'ws')
  fs.mkdirSync(path.join(repo, 'tests', 'e2e'), { recursive: true })
  const harness = await createHarness({
    plugins: [
      { id: 'fake-acp-provider', module: FAKE_ACP, enabled: true, config: {} },
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: appConfig({
          dir,
          ...tree,
          overrides: { workspaceDir: repo, agentPollIntervalMs: 1, agentRunTimeoutMs: 30_000 },
        }),
      },
    ],
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  try {
    const defaults = await fetch(`${http.baseUrl}/api/plugins/${ID}/defaults`).then((r) => r.json())
    assert.equal(defaults.engine, 'agent-mcp')
    const settings = await fetch(`${http.baseUrl}/api/plugins/${ID}/settings`).then((r) => r.json())
    assert.equal(settings.values.engine, 'agent-mcp')
    assert.equal(settings.effective.engine, 'agent-mcp')

    const runRes = await fetch(`${http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requirementId: '101',
        title: '默认引擎验证',
        outline: 'outline-a.md',
        targetUrl: 'https://app.example.test/#/',
        noRun: true,
      }),
    })
    assert.equal(runRes.status, 202)
    const { run } = await runRes.json()
    assert.equal(run.engine, 'agent-mcp')
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('agent-mcp 覆盖率阈值可配：按 gateGeneratedRatio 判定 passed 与 coverage-below-threshold', async () => {
  // fake-playwright 对 fail:true 的每个 spec 产出 1 passed + 1 failed（ratio = 0.5）。
  // 当 gateGeneratedRatio=0.7 时 0.5 不通过；当 gateGeneratedRatio=0.5 时 0.5 达标。
  const outline = ['# 阈值测试大纲', '', '### CASE-001 列表展示', '- automatable', ''].join('\n')

  const ctxStrict = await boot({ overrides: { gateGeneratedRatio: 0.7, agentMaxGenerateAttempts: 1 } })
  try {
    fs.writeFileSync(path.join(ctxStrict.tree.outlinesDir, 'ratio-strict.md'), outline, 'utf8')
    writePlaywrightControl(path.join(ctxStrict.repo, 'tests', 'e2e'), { fail: true })
    const r1 = await fetch(`${ctxStrict.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'ratio-strict.md', noRun: false }),
    }).then((r) => r.json())
    const f1 = await ctxStrict.waitRun(r1.run.id)
    const state1 = JSON.parse(fs.readFileSync(f1.statePath, 'utf8'))
    assert.equal(state1.coverage.ratio, 0.5)
    assert.equal(state1.coverage.threshold, 0.7)
    assert.equal(state1.coverage.passed, false)
    const reason1 = (f1.quality?.reasons || []).find((x) => x.code === 'coverage-below-threshold')
    assert.ok(reason1, '0.5 < 0.7 时应报 coverage-below-threshold')
    assert.match(reason1.message, /70\.0%/)
  } finally {
    await ctxStrict.cleanup()
  }

  const ctxRelaxed = await boot({ overrides: { gateGeneratedRatio: 0.5, agentMaxGenerateAttempts: 1 } })
  try {
    fs.writeFileSync(path.join(ctxRelaxed.tree.outlinesDir, 'ratio-relaxed.md'), outline, 'utf8')
    writePlaywrightControl(path.join(ctxRelaxed.repo, 'tests', 'e2e'), { fail: true })
    const r2 = await fetch(`${ctxRelaxed.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'ratio-relaxed.md', noRun: false }),
    }).then((r) => r.json())
    const f2 = await ctxRelaxed.waitRun(r2.run.id)
    const state2 = JSON.parse(fs.readFileSync(f2.statePath, 'utf8'))
    assert.equal(state2.coverage.ratio, 0.5)
    assert.equal(state2.coverage.threshold, 0.5)
    assert.equal(state2.coverage.passed, true)
    assert.ok(
      !(f2.quality?.reasons || []).some((x) => x.code === 'coverage-below-threshold'),
      '0.5 >= 0.5 时不应再报 coverage-below-threshold',
    )
  } finally {
    await ctxRelaxed.cleanup()
  }
})

test('agent-mcp 批量会话超时：已写盘 spec 与 fixme blocked 被抓回，仅缺失用例补跑且超时按批量放大', async () => {
  const fixmeSpec = [
    "import { test } from '@playwright/test'",
    "test.fixme('PRODUCT_BUG: 重复提示缺字段级错误', async () => {})",
    '',
  ].join('\n')
  const ctx = await boot({
    acpConfig: {
      batchTimeoutAfterCases: 2,
      batchSpecSourceByCase: { 'CASE-002': fixmeSpec },
    },
    overrides: { agentBatchSize: 3, agentMaxGenerateAttempts: 2, agentRunTimeoutMs: 30_000 },
  })
  try {
    const outline = [
      '# 批量超时大纲',
      '',
      '### CASE-001 [AC1] 列表展示',
      '- automatable',
      '',
      '### CASE-002 [AC1] 名称重复提示',
      '- automatable',
      '',
      '### CASE-003 [AC1] 重置按钮',
      '- automatable',
      '',
    ].join('\n')
    fs.writeFileSync(path.join(ctx.tree.outlinesDir, 'batch-timeout.md'), outline, 'utf8')
    const res = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'batch-timeout.md', noRun: true }),
    })
    assert.equal(res.status, 202, await res.clone().text())
    const { run } = await res.json()
    const final = await ctx.waitRun(run.id)

    const states = Object.fromEntries((final.casePlan?.cases || []).map((c) => [c.id, c.state]))
    assert.deepEqual(states, {
      'CASE-001': 'generated',
      'CASE-002': 'blocked',
      'CASE-003': 'generated',
    })
    assert.ok(
      (final.failures || []).some((item) => item.category === 'PRODUCT_BUG' && item.stepId === 'CASE-002'),
      '从 fixme spec 抓回的 blocked 要带 PRODUCT_BUG 证据',
    )

    const history = await ctx.history()
    assert.equal(history.length, 2, '1 次批量会话 + 仅为缺失的 CASE-003 补跑 1 次')
    // 批量会话超时 = 基础 30s * (1 + 2 * 0.55) = 63s。
    assert.equal(history[0].params.timeoutMs, 63_000)
    assert.doesNotMatch(history[0].prompt, /同目录已验证 spec 参考/)
    assert.match(history[1].label, /CASE-003/)
    // 补跑时同目录已有 CASE-001 的 spec：其头部作为参考注入，fixme 的 CASE-002 被跳过。
    assert.match(history[1].prompt, /同目录已验证 spec 参考/)
    assert.match(history[1].prompt, /fake batch spec for CASE-001/)
    assert.doesNotMatch(history[1].prompt, /PRODUCT_BUG: 重复提示缺字段级错误/)
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp specAuditRegenerate=true 同样作用于批量模式：命中的 spec 打回并按剩余尝试次数补跑', async () => {
  const badSpec = [
    "import { test } from '@playwright/test'",
    "test('CASE-001 分类保存', async ({ page }) => {",
    "  const dialog = page.locator('#weint-dialog-right')",
    "  const item = dialog.locator('.ant-form-item').filter({ has: dialog.locator('input') })",
    '})',
  ].join('\n')
  const ctx = await boot({
    acpConfig: { generatorSpecSource: badSpec },
    overrides: { agentBatchSize: 2, agentMaxGenerateAttempts: 2, specAuditRegenerate: true },
  })
  try {
    const outline = [
      '# 批量打回大纲',
      '',
      '### CASE-001 [AC1] 列表',
      '- automatable',
      '',
      '### CASE-002 [AC1] 搜索',
      '- automatable',
      '',
    ].join('\n')
    fs.writeFileSync(path.join(ctx.tree.outlinesDir, 'batch-audit.md'), outline, 'utf8')
    const res = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'batch-audit.md', noRun: true }),
    }).then((r) => r.json())
    const final = await ctx.waitRun(res.run.id)

    // 1 次批量会话 + 2 个被打回用例各补跑 1 次（剩余尝试次数 = 2 - 1）。
    assert.equal((await ctx.history()).length, 3)
    for (const planCase of final.casePlan.cases) {
      assert.equal(planCase.state, 'failed', `${planCase.id} 应因静态校验被打回`)
      assert.match(planCase.error, /filter-scope/)
    }
  } finally {
    await ctx.cleanup()
  }
})

test('agent-mcp 验收失败：Playwright 错误信息写进 casePlan 用例的 error', async () => {
  const ctx = await boot({ overrides: { agentMaxGenerateAttempts: 1 } })
  try {
    const outline = ['# 失败透传大纲', '', '### CASE-001 列表展示', '- automatable', ''].join('\n')
    fs.writeFileSync(path.join(ctx.tree.outlinesDir, 'fail-error.md'), outline, 'utf8')
    writePlaywrightControl(path.join(ctx.repo, 'tests', 'e2e'), { fail: true })
    const res = await fetch(`${ctx.http.baseUrl}/api/plugins/${ID}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...authedRun, outline: 'fail-error.md', noRun: false }),
    }).then((r) => r.json())
    const final = await ctx.waitRun(res.run.id)

    const failedResult = (final.caseResults || []).find((item) => item.status === 'failed')
    assert.match(failedResult?.error || '', /expect\(received\)\.toBe\(expected\)/)
    const planCase = final.casePlan.cases.find((item) => item.id === 'CASE-001')
    assert.equal(planCase.state, 'failed')
    assert.match(planCase.error, /expect\(received\)\.toBe\(expected\)/)
  } finally {
    await ctx.cleanup()
  }
})
