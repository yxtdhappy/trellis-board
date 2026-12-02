import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createHarness,
  makeWorkspace,
  startHttpServer,
  waitFor,
} from '@trellis-board/test-support/plugin-runtime.js'
import { pluginConfig } from './fixtures/witops-fixture.js'
import { createAgentSkillSync } from '../server/services/agent-skill-sync.js'

const PLUGIN_MODULE = fileURLToPath(new URL('../index.js', import.meta.url))
const SKILL_DIR = fileURLToPath(new URL('../agent-skill/witops-workitem', import.meta.url))

test('skill 同步注册仓库事件和 5 分钟定时器', () => {
  const events = []
  const schedule = []
  const sync = createAgentSkillSync({
    ctx: {
      events: {
        on(name) {
          events.push(name)
          return () => {}
        },
      },
      schedule: {
        every(intervalMs) {
          schedule.push(intervalMs)
          return 'timer'
        },
        cancel() {},
      },
      effect() {},
      log: { info() {}, warn() {} },
    },
    skillDir: SKILL_DIR,
  })
  sync.start({ reconcileOnStart: false })
  assert.deepEqual(events, ['repositories.changed', 'repository.added', 'repository.removed'])
  assert.deepEqual(schedule, [5 * 60 * 1000])
})

test('stop 后不再启动 reconcile', async () => {
  let calls = 0
  const sync = createAgentSkillSync({
    ctx: {
      agentSkills: {
        async reconcile() {
          calls += 1
          return { repositories: 0, summary: {} }
        },
      },
      events: { on: () => () => {} },
      schedule: { every: () => 'timer', cancel() {} },
      effect() {},
      log: { info() {}, warn() {} },
    },
    skillDir: SKILL_DIR,
  })
  sync.stop()
  await assert.rejects(() => sync.reconcile('after-stop'), /同步已停止/)
  assert.equal(calls, 0)
})

test('witops-core 启动和仓库变化时自动安装受管 skill', async () => {
  const workspace = makeWorkspace({ withRepository: true })
  const second = makeWorkspace({ withRepository: true })
  fs.mkdirSync(path.join(workspace.repositoryPath, '.codex'), { recursive: true })
  fs.mkdirSync(path.join(second.repositoryPath, '.claude'), { recursive: true })

  const harness = await createHarness({
    plugins: [
      {
        id: 'witops-core',
        module: PLUGIN_MODULE,
        enabled: true,
        config: pluginConfig({
          baseUrl: 'http://127.0.0.1:1',
          credentialSource: 'local',
        }),
      },
    ],
    repositories: workspace.repositories,
    hostVersion: '0.2.0',
    healthIntervalMs: 0,
  })
  const http = await startHttpServer(harness.runtime)
  try {
    const firstSkill = path.join(
      workspace.repositoryPath,
      '.agents',
      'skills',
      'witops-workitem',
      'SKILL.md',
    )
    assert.ok(await waitFor(() => fs.existsSync(firstSkill), { timeoutMs: 5000 }))
    const skillText = fs.readFileSync(firstSkill, 'utf8')
    const referenceText = fs.readFileSync(
      path.join(path.dirname(firstSkill), 'references', 'api.md'),
      'utf8',
    )
    assert.match(skillText, /name: witops-workitem/)
    for (const text of [skillText, referenceText]) {
      assert.doesNotMatch(text, /\.claude|\.codex|\.opencode|\.agents\/|LOCALAPPDATA/)
      assert.doesNotMatch(text, /```bash/)
      assert.doesNotMatch(text, /\\\r?\n/)
    }
    assert.ok(fs.existsSync(path.join(path.dirname(firstSkill), 'scripts', 'witops-agent.mjs')))

    harness.runtime.setRepositories([
      ...workspace.repositories,
      { id: 'repo-2', name: 'Second', path: second.repositoryPath },
    ])
    const secondSkill = path.join(
      second.repositoryPath,
      '.claude',
      'skills',
      'witops-workitem',
      'SKILL.md',
    )
    assert.ok(await waitFor(() => fs.existsSync(secondSkill), { timeoutMs: 5000 }))

    const status = await fetch(`${http.baseUrl}/api/plugins/witops-core/agent/status`).then(
      (response) => response.json(),
    )
    assert.equal(status.agentSkills.skill, 'witops-workitem')
    assert.equal(status.agentSkills.lastError, null)
    assert.ok(Array.isArray(status.projects))
  } finally {
    await http.close()
    await harness.cleanup()
    fs.rmSync(second.root, { recursive: true, force: true })
  }
})
