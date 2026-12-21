import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createHarness } from '@trellis-board/test-support/plugin-runtime.js'
import { globToRegExp, matchWriteGlobs } from '../server/services/generic-dispatch.js'

const PLUGIN_MODULE = fileURLToPath(new URL('../index.js', import.meta.url))
const FAKE_AGENT = fileURLToPath(new URL('./fixtures/fake-agent.js', import.meta.url))

function makeGitDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-generic-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'e2e@example.test'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'e2e'], { cwd: dir })
  fs.writeFileSync(path.join(dir, 'README.md'), 'fixture\n')
  execFileSync('git', ['add', 'README.md'], { cwd: dir })
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })
  return dir
}

async function setup({ config = {}, env = {} } = {}) {
  const cwd = makeGitDir()
  const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-generic-art-'))
  const traceFile = path.join(artifacts, 'acp-trace.jsonl')
  const mcpDump = path.join(artifacts, 'mcp-dump.json')
  const harness = await createHarness({
    plugins: [
      {
        id: 'acp-dispatch',
        module: PLUGIN_MODULE,
        enabled: true,
        config: {
          agent: 'opencode',
          command: process.execPath,
          args: [FAKE_AGENT],
          cwd,
          permission: { default: 'allow' },
          runTimeoutMs: 5000,
          env: { FAKE_ACP_TRACE: traceFile, FAKE_ACP_MCP_DUMP: mcpDump, ...env },
          ...config,
        },
      },
    ],
    hostVersion: '0.2.0',
  })
  const state = harness.supervisor.plugins.get('acp-dispatch')
  const call = async (method, params) => {
    const result = await harness.supervisor.dispatchCapability(
      state,
      'acp.dispatch',
      method,
      params,
      { version: '*', methods: [method] },
    )
    return result?.value ?? null
  }
  return {
    cwd,
    traceFile,
    mcpDump,
    harness,
    call,
    async waitDone(runId, timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const value = await call('runs.get', { runId })
        if (value.status !== 'running') return value
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
      throw new Error(`等待通用派发结束超时: ${runId}`)
    },
    async cleanup() {
      await harness.cleanup()
      fs.rmSync(cwd, { recursive: true, force: true })
      fs.rmSync(artifacts, { recursive: true, force: true })
    },
  }
}

test('glob 匹配：** / * / ? 与相对路径', () => {
  assert.ok(globToRegExp('tests/e2e/**').test('tests/e2e/foo/bar.spec.ts'))
  assert.ok(globToRegExp('**/*.spec.ts').test('a/b/c.spec.ts'))
  assert.ok(globToRegExp('*.md').test('a.md'))
  assert.ok(!globToRegExp('*.md').test('dir/a.md'))
  assert.ok(globToRegExp('tests/?/a.ts').test('tests/x/a.ts'))
  assert.deepEqual(
    matchWriteGlobs(['tests/e2e/a.spec.ts', 'src/main.ts'], ['tests/e2e/**']),
    ['src/main.ts'],
  )
})

test('acp.dispatch status.get 返回命令与并发配置', async () => {
  const context = await setup()
  try {
    const status = await context.call('status.get', {})
    assert.equal(status.configured, true)
    assert.equal(status.command, process.execPath)
    assert.equal(status.maxConcurrent, 1)
    assert.deepEqual(status.active, [])
  } finally {
    await context.cleanup()
  }
})

test('acp.dispatch runs.start 注入 mcpServers 到 session/new，并写回 run 记录', async () => {
  const context = await setup()
  try {
    const started = await context.call('runs.start', {
      cwd: context.cwd,
      prompt: '生成 spec',
      label: 'unit',
      timeoutMs: 4000,
      mcpServers: [
        { name: 'playwright-test', command: 'npx', args: ['playwright', 'run-test-mcp-server'] },
      ],
      env: { FAKE_ACP_EXTRA_WRITE_FILE: path.join(context.cwd, 'tests/e2e/a.spec.ts'), FAKE_ACP_EXTRA_WRITE_CONTENT: 'x' },
      allowedWriteGlobs: ['tests/e2e/**'],
    })
    assert.equal(started.started, true)
    const record = await context.waitDone(started.runId)
    assert.equal(record.status, 'succeeded', record.error ?? '')
    assert.deepEqual(record.mcpServers, ['playwright-test'])
    assert.deepEqual(record.changedFiles, ['tests/e2e/a.spec.ts'])
    assert.deepEqual(record.allowedWriteGlobs.violations, [])

    const dump = JSON.parse(fs.readFileSync(context.mcpDump, 'utf8'))
    assert.equal(dump.length, 1)
    assert.equal(dump[0].name, 'playwright-test')
    assert.equal(dump[0].command, 'npx')
    assert.deepEqual(dump[0].args, ['playwright', 'run-test-mcp-server'])

    const trace = fs
      .readFileSync(context.traceFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    const prompt = trace.find((entry) => entry.message?.method === 'session/prompt')
    assert.equal(prompt.message.params.prompt[0].text, '生成 spec')
  } finally {
    await context.cleanup()
  }
})

test('acp.dispatch 写入白名单外文件时标记失败并列出违规路径', async () => {
  const context = await setup()
  try {
    const started = await context.call('runs.start', {
      cwd: context.cwd,
      prompt: '生成 spec',
      timeoutMs: 4000,
      env: {
        FAKE_ACP_EXTRA_WRITE_FILE: path.join(context.cwd, 'src/main.ts'),
        FAKE_ACP_EXTRA_WRITE_CONTENT: 'x',
      },
      allowedWriteGlobs: ['tests/e2e/**'],
    })
    const record = await context.waitDone(started.runId)
    assert.equal(record.status, 'failed')
    assert.match(record.error, /allowedWriteGlobs/)
    assert.deepEqual(record.allowedWriteGlobs.violations, ['src/main.ts'])
  } finally {
    await context.cleanup()
  }
})

test('acp.dispatch runs.start 缺少 prompt 报 400，未知 runId 报 404', async () => {
  const context = await setup()
  try {
    await assert.rejects(() => context.call('runs.start', {}), /缺少 prompt/)
    await assert.rejects(() => context.call('runs.get', { runId: 'nope' }), /运行记录不存在/)
    await assert.rejects(() => context.call('runs.cancel', { runId: 'nope' }), /运行记录不存在/)
  } finally {
    await context.cleanup()
  }
})

test('acp.dispatch 运行前已有脏文件不误报，changedFiles 只含本次增量', async () => {
  const context = await setup()
  try {
    fs.appendFileSync(path.join(context.cwd, 'README.md'), 'dirty\n')
    fs.mkdirSync(path.join(context.cwd, 'src'), { recursive: true })
    fs.writeFileSync(path.join(context.cwd, 'src/dirty.ts'), 'dirty\n')
    const started = await context.call('runs.start', {
      cwd: context.cwd,
      prompt: '生成 spec',
      timeoutMs: 4000,
      env: {
        FAKE_ACP_EXTRA_WRITE_FILE: path.join(context.cwd, 'tests/e2e/ok.spec.ts'),
        FAKE_ACP_EXTRA_WRITE_CONTENT: 'x',
      },
      allowedWriteGlobs: ['tests/e2e/**'],
    })
    const record = await context.waitDone(started.runId)
    assert.equal(record.status, 'succeeded', record.error ?? '')
    assert.deepEqual(record.changedFiles, ['tests/e2e/ok.spec.ts'])
    assert.deepEqual(record.allowedWriteGlobs.violations, [])
  } finally {
    await context.cleanup()
  }
})

test('acp.dispatch 修改运行前已有的脏文件仍被白名单拦截', async () => {
  const context = await setup()
  try {
    fs.mkdirSync(path.join(context.cwd, 'src'), { recursive: true })
    fs.writeFileSync(path.join(context.cwd, 'src/dirty.ts'), 'dirty\n')
    const started = await context.call('runs.start', {
      cwd: context.cwd,
      prompt: '生成 spec',
      timeoutMs: 4000,
      env: {
        FAKE_ACP_EXTRA_WRITE_FILE: path.join(context.cwd, 'src/dirty.ts'),
        FAKE_ACP_EXTRA_WRITE_CONTENT: 'changed-by-agent',
      },
      allowedWriteGlobs: ['tests/e2e/**'],
    })
    const record = await context.waitDone(started.runId)
    assert.equal(record.status, 'failed')
    assert.deepEqual(record.allowedWriteGlobs.violations, ['src/dirty.ts'])
  } finally {
    await context.cleanup()
  }
})
