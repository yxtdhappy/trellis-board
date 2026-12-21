import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createHarness,
  startHttpServer,
  waitFor,
} from '@trellis-board/test-support/plugin-runtime.js'
import { appConfig, writeAppTree } from './fixtures/app-fixtures.js'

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

async function boot({ acpConfig = {}, overrides = {} } = {}) {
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

test('agent-mcp runs.start：逐 CASE Generator → 落盘 → Playwright 验收 → 固化证据', async () => {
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
    // 生成运行恒为实验态（与 legacy-cli 一致）：固化结论看 solidify，不看 status。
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
    assert.equal(final.solidify.state, 'solidified')
    assert.equal(final.casePlan.cases.find((item) => item.id === 'CASE-001').state, 'generated')
    assert.equal(final.casePlan.cases.find((item) => item.id === 'CASE-002').state, 'unsupported')
    assert.equal(final.casePlan.cases.find((item) => item.id === 'CASE-003').state, 'manual')
    assert.ok(final.caseResults.length >= 1)
    assert.equal(final.quality.gate, 'passed')
    assert.ok(final.scriptHash)
  } finally {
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
