import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAgentSkillService } from '../plugins/agent-skill-service.js'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-agent-skill-'))
  return {
    root,
    service(version = '2.2.0') {
      return createAgentSkillService({
        repositoriesProvider: () => [{ id: 'repo-1', name: 'Repo 1', path: root }],
        now: () => '2026-11-30T12:00:00.000Z',
        logger: { warn() {} },
      })
    },
    state(version = '2.2.0') {
      return { id: 'witops-core', manifest: { id: 'witops-core', version } }
    },
  }
}

function bundle(version = 'v1') {
  return {
    skill: 'witops-workitem',
    files: [
      { path: 'SKILL.md', content: `---\nname: witops-workitem\n---\n${version}\n` },
      { path: 'references/api.md', content: `# API ${version}\n` },
    ],
  }
}

test('受管 skill 安装到共享根和全部 7 个产品 Agent', async () => {
  const f = fixture()
  try {
    for (const marker of ['.claude', '.opencode', '.codex', '.omp', '.agent', '.dsh']) {
      fs.mkdirSync(path.join(f.root, marker), { recursive: true })
    }
    const result = await f.service().reconcile(bundle(), f.state())

    assert.equal(result.summary.installed, 6)
    assert.equal(result.repositories, 1)
    assert.deepEqual([...new Set(result.results.flatMap((entry) => entry.agents))].sort(), [
      'antigravity',
      'claude-code',
      'codex',
      'dsh',
      'omp',
      'opencode',
      'pi',
    ])
    for (const root of [
      '.claude/skills',
      '.opencode/skills',
      '.agents/skills',
      '.omp/skills',
      '.agent/skills',
      '.dsh/skills',
    ]) {
      assert.equal(
        fs.readFileSync(path.join(f.root, root, 'witops-workitem', 'SKILL.md'), 'utf8'),
        bundle().files[0].content,
        root,
      )
      assert.ok(
        fs.existsSync(path.join(f.root, root, 'witops-workitem', '.witops-managed.json')),
        root,
      )
    }
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true })
  }
})

test('版本更新只覆盖未修改的受管文件，用户修改会冲突且保持原样', async () => {
  const f = fixture()
  try {
    fs.mkdirSync(path.join(f.root, '.claude'), { recursive: true })
    await f.service().reconcile(bundle('v1'), f.state('2.2.0'))
    const updated = await f.service().reconcile(bundle('v2'), f.state('2.3.0'))
    assert.equal(updated.summary.updated, 1)

    const skillFile = path.join(f.root, '.claude', 'skills', 'witops-workitem', 'SKILL.md')
    fs.writeFileSync(skillFile, 'user content\n')
    const conflict = await f.service().reconcile(bundle('v3'), f.state('2.4.0'))
    assert.equal(conflict.summary.conflict, 1)
    assert.equal(conflict.results[0].reason, 'user-modified')
    assert.equal(fs.readFileSync(skillFile, 'utf8'), 'user content\n')
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true })
  }
})

test('未受管同名目录与路径越界都拒绝写入', async () => {
  const f = fixture()
  try {
    fs.mkdirSync(path.join(f.root, '.claude', 'skills', 'witops-workitem'), {
      recursive: true,
    })
    fs.writeFileSync(
      path.join(f.root, '.claude', 'skills', 'witops-workitem', 'SKILL.md'),
      'user-owned\n',
    )
    const conflict = await f.service().reconcile(bundle(), f.state())
    assert.equal(conflict.summary.conflict, 1)
    assert.equal(
      fs.readFileSync(
        path.join(f.root, '.claude', 'skills', 'witops-workitem', 'SKILL.md'),
        'utf8',
      ),
      'user-owned\n',
    )

    await assert.rejects(
      () =>
        f.service().reconcile(
          {
            skill: 'witops-workitem',
            files: [{ path: '../escape.md', content: 'x' }],
          },
          f.state(),
        ),
      /路径无效|路径越界/,
    )
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true })
  }
})

test('没有检测到 Agent 目录时跳过，不创建平台配置', async () => {
  const f = fixture()
  try {
    const result = await f.service().reconcile(bundle(), f.state())
    assert.equal(result.summary.skipped, 6)
    assert.equal(fs.existsSync(path.join(f.root, '.claude')), false)
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true })
  }
})

test('技能根是符号链接时拒绝写入且不越出项目目录', async (t) => {
  const f = fixture()
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-agent-skill-outside-'))
  try {
    fs.mkdirSync(path.join(f.root, '.claude'), { recursive: true })
    try {
      fs.symlinkSync(outside, path.join(f.root, '.claude', 'skills'), 'junction')
    } catch {
      t.skip('当前平台不允许创建目录链接')
      return
    }
    const result = await f.service().reconcile(bundle(), f.state())
    assert.equal(result.summary.conflict, 1)
    assert.equal(result.results[0].reason, 'symbolic-link')
    assert.equal(fs.existsSync(path.join(outside, 'witops-workitem')), false)
  } finally {
    try {
      fs.unlinkSync(path.join(f.root, '.claude', 'skills'))
    } catch {
      // 链接可能尚未创建。
    }
    fs.rmSync(f.root, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('纯 AGY 2.0 仓库只写 .agents/skills，存量 AGY 1.0 仓库仍兼容 .agent/skills', async () => {
  const v2 = fixture()
  const v1 = fixture()
  try {
    fs.mkdirSync(path.join(v2.root, '.agents'), { recursive: true })
    const resV2 = await v2.service().reconcile(bundle(), v2.state())
    assert.equal(resV2.summary.installed, 1)
    const installedV2 = resV2.results.filter((entry) => entry.status === 'installed')
    assert.equal(installedV2.length, 1)
    assert.equal(installedV2[0].root, '.agents/skills')
    assert.ok(installedV2[0].agents.includes('antigravity'))
    assert.equal(fs.existsSync(path.join(v2.root, '.agent')), false)

    fs.mkdirSync(path.join(v1.root, '.agent'), { recursive: true })
    const resV1 = await v1.service().reconcile(bundle(), v1.state())
    assert.equal(resV1.summary.installed, 1)
    const installedV1 = resV1.results.filter((entry) => entry.status === 'installed')
    assert.equal(installedV1.length, 1)
    assert.equal(installedV1[0].root, '.agent/skills')
    assert.deepEqual(installedV1[0].agents, ['antigravity'])
  } finally {
    fs.rmSync(v2.root, { recursive: true, force: true })
    fs.rmSync(v1.root, { recursive: true, force: true })
  }
})

test('插件停止后 reconcile 不再写入技能文件', async () => {
  const f = fixture()
  try {
    fs.mkdirSync(path.join(f.root, '.claude'), { recursive: true })
    const result = await f.service().reconcile(bundle(), f.state(), {
      shouldStop: () => true,
    })
    assert.equal(result.cancelled, true)
    assert.equal(result.summary.cancelled, 1)
    assert.equal(
      fs.existsSync(path.join(f.root, '.claude', 'skills', 'witops-workitem', 'SKILL.md')),
      false,
    )
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true })
  }
})
