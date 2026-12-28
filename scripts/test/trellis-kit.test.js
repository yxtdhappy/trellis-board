import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const ROOT_DIR = path.resolve(import.meta.dirname, '../..')
const KIT_DIR = path.join(ROOT_DIR, 'trellis-kit')
const APPLY_PY = path.join(KIT_DIR, 'apply.py')
const PYTHON = process.env.TRELLIS_PYTHON || 'python'

function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  try {
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function runPython(args, cwd = ROOT_DIR) {
  return execFileSync(PYTHON, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', TRELLIS_CONTEXT_ID: 'test-session' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function runPythonResult(args, cwd = ROOT_DIR) {
  try {
    const stdout = runPython(args, cwd)
    return { status: 0, stdout, stderr: '' }
  } catch (error) {
    return {
      status: error.status ?? 1,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
    }
  }
}

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function listFiles(root) {
  const files = []
  const walk = (dir, prefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full, rel)
      else if (entry.isFile()) files.push(rel)
    }
  }
  walk(root)
  return files.sort()
}

function initTempGitRepo(dir) {
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.name', 'Trellis Test'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  fs.writeFileSync(path.join(dir, 'README.md'), '# test\n', 'utf8')
  git(dir, ['add', 'README.md'])
  git(dir, ['commit', '-m', 'init'])
  fs.cpSync(path.join(ROOT_DIR, '.trellis', 'scripts'), path.join(dir, '.trellis', 'scripts'), {
    recursive: true,
    filter: (src) => !src.includes('__pycache__'),
  })
  runPython([APPLY_PY, '--target', dir, '--force'], ROOT_DIR)
  fs.mkdirSync(path.join(dir, '.trellis', 'tasks'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.trellis', '.developer'), 'name=tester\n', 'utf8')
  git(dir, ['add', '.'])
  git(dir, ['commit', '-m', 'chore: init trellis'])
  git(dir, ['checkout', '-b', 'feat/test'])
}

test('skill source and overlay scripts stay byte-identical and dead claude skills removed', () => {
  const repoSkill = path.join(ROOT_DIR, '.agents/skills/trellis-task-state/SKILL.md')
  const overlaySkill = path.join(KIT_DIR, 'overlay/.agents/skills/trellis-task-state/SKILL.md')
  const skillText = fs.readFileSync(overlaySkill, 'utf8')

  // `.agents/` is local-only by design; when present, keep it identical to the shipped overlay.
  if (fs.existsSync(repoSkill)) {
    assert.equal(fs.readFileSync(repoSkill).equals(fs.readFileSync(overlaySkill)), true)
  }
  assert.match(skillText, /--force-degraded/)
  assert.match(skillText, /## Evidence source/)
  assert.equal(fs.existsSync(path.join(KIT_DIR, 'overlay/.claude/skills')), false)

  const manifest = JSON.parse(fs.readFileSync(path.join(KIT_DIR, 'manifest.json'), 'utf8'))
  const dupClaudeSkills = manifest.components.filter(
    (item) => item.platform === 'claude-code' && String(item.target).endsWith('/SKILL.md'),
  )
  assert.equal(dupClaudeSkills.length, 0)

  const openCodePlugins = manifest.components.filter(
    (item) => item.platform === 'opencode' && String(item.target).startsWith('.opencode/plugins/'),
  )
  assert.equal(openCodePlugins.length, 3)
  for (const plugin of openCodePlugins) {
    const source = fs.readFileSync(path.join(KIT_DIR, 'overlay', plugin.source), 'utf8')
    assert.match(source, /export default \{ id: "[^"]+", setup: server \}/)
    assert.match(source, /api\.(session|tool)\.hook\(/)
    assert.doesNotMatch(source, /effect: server/)
    assert.doesNotMatch(source, /MESSAGES_TRANSFORM_HOOK\]:/)
  }

  for (const rel of ['.opencode/lib/session-utils.js', '.opencode/lib/trellis-context.js']) {
    assert.match(
      fs.readFileSync(path.join(KIT_DIR, 'overlay', rel), 'utf8'),
      /windowsHide:\s*true/,
      `${rel} must hide Windows child consoles`,
    )
  }
  for (const rel of [
    '.trellis/scripts/common/git.py',
    '.trellis/scripts/common/session_context.py',
  ]) {
    assert.match(
      fs.readFileSync(path.join(KIT_DIR, 'overlay', rel), 'utf8'),
      /CREATE_NO_WINDOW/,
      `${rel} must hide Windows child consoles`,
    )
  }

  for (const rel of ['.trellis/scripts/task.py', '.trellis/scripts/common/task_store.py']) {
    assert.equal(
      fs
        .readFileSync(path.join(ROOT_DIR, rel))
        .equals(fs.readFileSync(path.join(KIT_DIR, 'overlay', rel))),
      true,
      `${rel} differs from overlay`,
    )
  }

  withTempDir('trellis-kit-skills-', (tmp) => {
    runPython([APPLY_PY, '--target', tmp, '--force', '--platform', 'claude-code'])
    runPython([APPLY_PY, '--target', tmp, '--force', '--platform', 'codex'])
    runPython([APPLY_PY, '--target', tmp, '--force', '--platform', 'opencode'])

    for (const plugin of openCodePlugins) {
      assert.equal(
        fs.readFileSync(path.join(tmp, plugin.target), 'utf8').includes('export default { id:'),
        true,
        `${plugin.target} was not applied`,
      )
    }

    assert.equal(
      fs
        .readFileSync(path.join(tmp, '.claude/skills/trellis-task-state/SKILL.md'))
        .equals(fs.readFileSync(overlaySkill)),
      true,
    )
    assert.equal(
      fs
        .readFileSync(path.join(tmp, '.agents/skills/trellis-task-state/SKILL.md'))
        .equals(fs.readFileSync(overlaySkill)),
      true,
    )
  })
})

test('state_persist_degraded can be resolved by start --commit-state', () => {
  withTempDir('trellis-degraded-', (repo) => {
    initTempGitRepo(repo)
    const taskPy = path.join(repo, '.trellis/scripts/task.py')
    const created = runPython(
      [
        taskPy,
        'create',
        'Degraded recovery',
        '--slug',
        'degraded-recovery',
        '--description',
        'test recovery',
        '--work-type',
        'backend',
        '--task-type',
        'complex',
        '--base-branch',
        'main',
        '--no-start',
      ],
      repo,
    ).trim()
    const taskPath = path.join(repo, created)
    fs.writeFileSync(path.join(taskPath, 'design.md'), '# Design\n', 'utf8')
    fs.writeFileSync(path.join(taskPath, 'implement.md'), '# Implement\n', 'utf8')

    runPython(
      [taskPy, 'start', created, '--no-commit-state', '--force-degraded', '--reason', 'test'],
      repo,
    )

    const degradedVerify = runPythonResult([taskPy, 'verify', created, '--strict'], repo)
    assert.notEqual(degradedVerify.status, 0)
    assert.match(degradedVerify.stdout, /state_persist_degraded/)
    assert.doesNotMatch(degradedVerify.stdout, /doctor --fix/)

    runPython([taskPy, 'start', created, '--commit-state'], repo)
    assert.equal(
      git(repo, ['status', '--porcelain', '--', `${created}/.state-events.jsonl`]).trim(),
      '',
    )

    fs.writeFileSync(path.join(repo, 'work.txt'), 'done\n', 'utf8')
    git(repo, ['add', 'work.txt'])
    git(repo, ['commit', '-m', 'feat: work'])
    runPython([taskPy, 'set-commit', created, 'HEAD'], repo)

    fs.writeFileSync(path.join(taskPath, 'implementation-report.md'), '# Impl\n', 'utf8')
    fs.writeFileSync(
      path.join(taskPath, 'check-report.md'),
      '---\nmode: independent\nagent: trellis-check\nsession: test\n---\n# Check\n',
      'utf8',
    )
    runPython([taskPy, 'stamp-check', created, '--scope', 'work.txt', '--base', 'HEAD'], repo)
    runPython([taskPy, 'set-commit', created, 'HEAD'], repo)

    const cleanVerify = runPythonResult([taskPy, 'verify', created, '--strict'], repo)
    assert.equal(cleanVerify.status, 0, cleanVerify.stdout + cleanVerify.stderr)

    const archived = runPythonResult([taskPy, 'archive', created, '--no-commit'], repo)
    assert.equal(archived.status, 0, archived.stdout + archived.stderr)
  })
})

test('task_type_pending cannot bypass verify or archive while legacy unlabeled tasks remain allowed', () => {
  withTempDir('trellis-pending-', (repo) => {
    initTempGitRepo(repo)
    const taskPy = path.join(repo, '.trellis/scripts/task.py')

    const pendingDir = runPython(
      [
        taskPy,
        'create',
        'Pending task',
        '--slug',
        'pending-task',
        '--description',
        'missing task_type',
        '--work-type',
        'backend',
        '--base-branch',
        'main',
        '--no-start',
      ],
      repo,
    ).trim()
    runPython([taskPy, 'start', pendingDir], repo)

    const verifyRes = runPythonResult([taskPy, 'verify', pendingDir], repo)
    assert.notEqual(verifyRes.status, 0)
    assert.match(verifyRes.stdout, /task_type_pending/)

    const archivePending = runPythonResult([taskPy, 'archive', pendingDir, '--no-commit'], repo)
    assert.notEqual(archivePending.status, 0)
    assert.match(archivePending.stderr, /task_type_pending/)

    const legacyDir = runPython(
      [
        taskPy,
        'create',
        'Legacy task',
        '--slug',
        'legacy-task',
        '--description',
        'legacy unlabeled',
        '--allow-unlabeled',
        '--base-branch',
        'main',
        '--no-start',
      ],
      repo,
    ).trim()
    runPython([taskPy, 'start', legacyDir], repo)

    const archiveLegacy = runPythonResult([taskPy, 'archive', legacyDir, '--no-commit'], repo)
    assert.equal(archiveLegacy.status, 0, archiveLegacy.stderr)
  })
})

test('apply.py syncs TRELLIS-BOARD workflow rules into AGENTS.md idempotently', () => {
  const snippet = fs
    .readFileSync(path.join(KIT_DIR, 'snippets/agents-workflow-rules.md'), 'utf8')
    .trim()
  const rootAgents = fs.readFileSync(path.join(ROOT_DIR, 'AGENTS.md'), 'utf8')
  assert.equal(rootAgents.includes(snippet), true)

  withTempDir('trellis-agents-md-', (tmp) => {
    const agentsPath = path.join(tmp, 'AGENTS.md')
    fs.writeFileSync(
      agentsPath,
      '<!-- TRELLIS:START -->\n# Trellis Instructions\n<!-- TRELLIS:END -->\n\n# Custom Project Rule\nKeep this.\n',
      'utf8',
    )

    runPython([APPLY_PY, '--target', tmp, '--force'])
    const afterFirst = fs.readFileSync(agentsPath, 'utf8')
    assert.match(afterFirst, /<!-- TRELLIS:START -->[\s\S]*<!-- TRELLIS:END -->/)
    assert.match(afterFirst, /# Custom Project Rule/)
    assert.equal(afterFirst.includes(snippet), true)

    runPython([APPLY_PY, '--target', tmp, '--force'])
    const afterSecond = fs.readFileSync(agentsPath, 'utf8')
    assert.equal(afterSecond, afterFirst)
    assert.equal(afterSecond.split('## Trellis Workflow 优先规则').length - 1, 1)

    fs.writeFileSync(
      agentsPath,
      afterSecond.replace('## Trellis Workflow 优先规则', '## Trellis Workflow 优先规则 (stale)'),
      'utf8',
    )
    const conflict = runPythonResult([APPLY_PY, '--target', tmp])
    assert.notEqual(conflict.status, 0)
    assert.match(conflict.stderr, /conflict:/)

    runPython([APPLY_PY, '--target', tmp, '--force'])
    assert.equal(fs.readFileSync(agentsPath, 'utf8'), afterFirst)
  })

  withTempDir('trellis-agents-create-', (tmp) => {
    runPython([APPLY_PY, '--target', tmp, '--agent-only'])
    assert.equal(fs.existsSync(path.join(tmp, 'AGENTS.md')), false)

    runPython([APPLY_PY, '--target', tmp])
    assert.equal(fs.readFileSync(path.join(tmp, 'AGENTS.md'), 'utf8').trim(), snippet)
  })
})

test('apply.py records optional features without copying their descriptors', () => {
  withTempDir('trellis-kit-feature-', (target) => {
    const markerPath = path.join(target, '.trellis', '.kit-version')

    runPython([APPLY_PY, '--target', target, '--force'], ROOT_DIR)
    let marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
    assert.deepEqual(marker.features, [])
    assert.equal(fs.existsSync(path.join(target, 'features/company-spec/feature.json')), false)

    runPython([APPLY_PY, '--target', target, '--force', '--feature', 'company-spec'], ROOT_DIR)
    marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
    assert.deepEqual(marker.features, ['company-spec'])
    assert.equal(fs.existsSync(path.join(target, 'features/company-spec/feature.json')), false)

    runPython([APPLY_PY, '--target', target, '--force'], ROOT_DIR)
    marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
    assert.deepEqual(marker.features, ['company-spec'])

    const unknown = runPythonResult(
      [APPLY_PY, '--target', target, '--force', '--feature', 'unknown'],
      ROOT_DIR,
    )
    assert.notEqual(unknown.status, 0)
    assert.match(unknown.stderr, /unknown feature/)

    const agentOnly = runPythonResult(
      [APPLY_PY, '--target', target, '--force', '--agent-only', '--feature', 'company-spec'],
      ROOT_DIR,
    )
    assert.notEqual(agentOnly.status, 0)
    assert.match(agentOnly.stderr, /--agent-only/)
  })
})

test('every manifest component matches the self-contained overlay', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(KIT_DIR, 'manifest.json'), 'utf8'))
  for (const component of manifest.components) {
    if (!component.source) continue
    const source = path.join(ROOT_DIR, component.source)
    const overlay = path.join(KIT_DIR, 'overlay', component.source)
    if (!fs.existsSync(source)) {
      // 平台源文件可能位于被 gitignore 的目录（如 .claude/），CI 只检出 overlay。
      assert.equal(
        fs.existsSync(overlay),
        true,
        `missing overlay for ${component.id}: ${component.source}`,
      )
      continue
    }
    if (component.directory) {
      assert.equal(
        fs.existsSync(overlay),
        true,
        `missing overlay directory for ${component.id}: ${component.source}`,
      )
      const sourceFiles = listFiles(source)
      const overlayFiles = listFiles(overlay)
      assert.deepEqual(overlayFiles, sourceFiles, `${component.id} overlay file list differs`)
      for (const rel of sourceFiles) {
        assert.equal(
          fs.readFileSync(path.join(source, rel)).equals(fs.readFileSync(path.join(overlay, rel))),
          true,
          `${component.id} overlay differs: ${rel}`,
        )
      }
    } else {
      assert.equal(
        fs.existsSync(overlay),
        true,
        `missing overlay file for ${component.id}: ${component.source}`,
      )
      assert.equal(
        fs.readFileSync(source).equals(fs.readFileSync(overlay)),
        true,
        `${component.id} overlay differs: ${component.source}`,
      )
    }
  }
})

test('portable package stays single-file and build.rs embeds trellis-kit', (t) => {
  if (process.platform !== 'win32') {
    t.skip('portable packaging is Windows-only')
    return
  }

  const pwsh = process.env.TRELLIS_PWSH || 'pwsh'
  try {
    execFileSync(pwsh, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch {
    t.skip('pwsh is not available')
    return
  }

  withTempDir('trellis-portable-', (sandbox) => {
    const release = path.join(sandbox, 'release')
    const output = path.join(release, 'bundle', 'portable')
    fs.mkdirSync(release, { recursive: true })
    fs.writeFileSync(path.join(release, 'trellis-board-client.exe'), 'fake executable')

    execFileSync(
      pwsh,
      [
        '-NoProfile',
        '-File',
        path.join(ROOT_DIR, 'packages/desktop/package-portable.ps1'),
        '-ReleaseDirectory',
        release,
        '-OutputDirectory',
        output,
      ],
      { cwd: ROOT_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )

    const packageDir = fs
      .readdirSync(output)
      .find(
        (name) =>
          name.startsWith('TrellisBoard_') && fs.statSync(path.join(output, name)).isDirectory(),
      )
    assert.ok(packageDir, 'portable package directory missing')

    for (const relative of [
      'trellis-board-client.exe',
      'VERSION.txt',
      'SHA256SUMS.txt',
      '使用说明.txt',
    ]) {
      assert.equal(
        fs.existsSync(path.join(output, packageDir, relative)),
        true,
        `portable package is missing ${relative}`,
      )
    }
    assert.equal(
      fs.existsSync(path.join(output, packageDir, 'trellis-kit')),
      false,
      'portable package must not ship trellis-kit as a sibling directory',
    )

    const buildSource = fs.readFileSync(
      path.join(ROOT_DIR, 'packages/desktop/src-tauri/build.rs'),
      'utf8',
    )
    assert.match(buildSource, /trellis-kit/)
    assert.match(buildSource, /embedded_kit_assets/)
    assert.equal(
      fs.existsSync(path.join(ROOT_DIR, 'packages/desktop/src-tauri/src/kit_assets.rs')),
      true,
    )
  })
})

function runHookJson(hookPath, payload, cwd, envOverrides = {}) {
  const stdout = execFileSync(PYTHON, [hookPath], {
    cwd,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', ...envOverrides },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  return JSON.parse(stdout.trim())
}

test('antigravity 2.0 apply migrates upstream 1.0 skills, renders hooks.json, and safely prunes', () => {
  withTempDir('trellis-agy-v2-migrate-', (repo) => {
    const write = (rel, content) => {
      const full = path.join(repo, rel)
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, content, 'utf8')
    }
    write('.agent/workflows/start.md', '# old start\n')
    write('.agent/workflows/continue.md', '# old continue\n')
    write('.agent/workflows/finish-work.md', '# old finish\n')
    write('.agent/workflows/my-custom.md', '# custom workflow\n')
    write('.agent/skills/trellis-before-dev/SKILL.md', '# upstream before-dev\n')
    write('.agent/skills/trellis-channel/references/forum.md', '# upstream forum\n')
    write('.agent/skills/trellis-brainstorm/SKILL.md', '# upstream brainstorm\n')
    write('.agent/skills/my-skill/SKILL.md', '# custom skill\n')
    write(
      '.trellis/.template-hashes.json',
      JSON.stringify(
        {
          __version: 2,
          hashes: {
            '.agent/workflows/start.md': 'h1',
            '.agent/skills/trellis-before-dev/SKILL.md': 'h2',
            '.agent\\skills\\trellis-brainstorm\\SKILL.md': 'h3',
            '.agent/workflows/my-custom.md': 'keep-custom',
            '.trellis/workflow.md': 'keep-core',
          },
        },
        null,
        2,
      ) + '\n',
    )

    runPython([APPLY_PY, '--target', repo, '--force', '--dry-run', '--platform', 'antigravity'])
    assert.equal(fs.existsSync(path.join(repo, '.agent/workflows/start.md')), true)
    assert.equal(fs.existsSync(path.join(repo, '.agents/hooks.json')), false)

    runPython([APPLY_PY, '--target', repo, '--force', '--platform', 'antigravity'])

    // Migrated upstream non-override skills
    assert.equal(
      fs.readFileSync(path.join(repo, '.agents/skills/trellis-before-dev/SKILL.md'), 'utf8'),
      '# upstream before-dev\n',
    )
    assert.equal(
      fs.readFileSync(
        path.join(repo, '.agents/skills/trellis-channel/references/forum.md'),
        'utf8',
      ),
      '# upstream forum\n',
    )

    // Board overlay overrides win over upstream copies
    for (const rel of [
      '.agents/skills/trellis-brainstorm/SKILL.md',
      '.agents/skills/trellis-start/SKILL.md',
      '.agents/skills/trellis-api-e2e/SKILL.md',
    ]) {
      assert.equal(
        fs.readFileSync(path.join(repo, rel)).equals(fs.readFileSync(path.join(KIT_DIR, 'overlay', rel))),
        true,
        rel,
      )
    }

    // Rendered hooks.json + idempotent re-run without --force
    const hooksRaw = fs.readFileSync(path.join(repo, '.agents/hooks.json'), 'utf8')
    assert.doesNotMatch(hooksRaw, /\{\{PYTHON_CMD\}\}/)
    const hooksConfig = JSON.parse(hooksRaw)
    assert.ok(hooksConfig['trellis-workflow'])
    runPython([APPLY_PY, '--target', repo, '--platform', 'antigravity'])

    // All 4 hooks and 3 agents exist
    for (const rel of [
      '.agents/hooks/session-start.py',
      '.agents/hooks/inject-workflow-state.py',
      '.agents/hooks/inject-subagent-context.py',
      '.agents/hooks/inject-shell-session-context.py',
      '.agents/agents/trellis-implement.md',
      '.agents/agents/trellis-check.md',
      '.agents/agents/trellis-research.md',
    ]) {
      assert.equal(fs.existsSync(path.join(repo, rel)), true, rel)
    }

    // Known Trellis 1.0 entries removed; custom user files kept
    assert.equal(fs.existsSync(path.join(repo, '.agent/workflows/start.md')), false)
    assert.equal(fs.existsSync(path.join(repo, '.agent/workflows/continue.md')), false)
    assert.equal(fs.existsSync(path.join(repo, '.agent/workflows/finish-work.md')), false)
    assert.equal(fs.existsSync(path.join(repo, '.agent/skills/trellis-before-dev')), false)
    assert.equal(fs.existsSync(path.join(repo, '.agent/skills/trellis-brainstorm')), false)
    assert.equal(
      fs.readFileSync(path.join(repo, '.agent/workflows/my-custom.md'), 'utf8'),
      '# custom workflow\n',
    )
    assert.equal(
      fs.readFileSync(path.join(repo, '.agent/skills/my-skill/SKILL.md'), 'utf8'),
      '# custom skill\n',
    )

    // Template hashes pruned only deleted keys
    const hashes = JSON.parse(
      fs.readFileSync(path.join(repo, '.trellis/.template-hashes.json'), 'utf8'),
    ).hashes
    assert.equal('.agent/workflows/start.md' in hashes, false)
    assert.equal('.agent/skills/trellis-before-dev/SKILL.md' in hashes, false)
    assert.equal('.agent\\skills\\trellis-brainstorm\\SKILL.md' in hashes, false)
    assert.equal(hashes['.agent/workflows/my-custom.md'], 'keep-custom')
    assert.equal(hashes['.trellis/workflow.md'], 'keep-core')
  })

  withTempDir('trellis-agy-v2-clean-', (repo) => {
    const wf = path.join(repo, '.agent/workflows/start.md')
    fs.mkdirSync(path.dirname(wf), { recursive: true })
    fs.writeFileSync(wf, '# old start\n', 'utf8')
    runPython([APPLY_PY, '--target', repo, '--force', '--platform', 'antigravity'])
    assert.equal(fs.existsSync(path.join(repo, '.agent')), false)
  })

  // Upgrading a 1.0 repo without --force must not self-conflict on Board-managed skills
  withTempDir('trellis-agy-v2-no-force-', (repo) => {
    const upstreamBrainstorm = path.join(repo, '.agent/skills/trellis-brainstorm/SKILL.md')
    fs.mkdirSync(path.dirname(upstreamBrainstorm), { recursive: true })
    fs.writeFileSync(upstreamBrainstorm, '# upstream brainstorm\n', 'utf8')
    runPython([APPLY_PY, '--target', repo, '--platform', 'antigravity'])
    assert.equal(
      fs
        .readFileSync(path.join(repo, '.agents/skills/trellis-brainstorm/SKILL.md'))
        .equals(fs.readFileSync(path.join(KIT_DIR, 'overlay/.agents/skills/trellis-brainstorm/SKILL.md'))),
      true,
    )
    assert.equal(fs.existsSync(path.join(repo, '.agent')), false)
  })

  // Symlinked .agent/ must never be traversed or deleted outside target
  withTempDir('trellis-agy-v2-symlink-', (repo) => {
    withTempDir('trellis-agy-v2-outside-', (outside) => {
      const outsideWf = path.join(outside, 'workflows/start.md')
      const outsideSkill = path.join(outside, 'skills/trellis-before-dev/SKILL.md')
      fs.mkdirSync(path.dirname(outsideWf), { recursive: true })
      fs.mkdirSync(path.dirname(outsideSkill), { recursive: true })
      fs.writeFileSync(outsideWf, '# outside start\n', 'utf8')
      fs.writeFileSync(outsideSkill, '# outside skill\n', 'utf8')
      try {
        fs.symlinkSync(outside, path.join(repo, '.agent'), 'junction')
      } catch {
        return
      }
      try {
        runPython([APPLY_PY, '--target', repo, '--force', '--platform', 'antigravity'])
        assert.equal(fs.existsSync(outsideWf), true)
        assert.equal(fs.existsSync(outsideSkill), true)
        assert.equal(
          fs.existsSync(path.join(repo, '.agents/skills/trellis-before-dev/SKILL.md')),
          false,
        )
      } finally {
        try {
          fs.unlinkSync(path.join(repo, '.agent'))
        } catch {
          // ignore
        }
      }
    })
  })
})

test('antigravity 2.0 hooks follow strict protojson and support subagent + ticket bridge', () => {
  withTempDir('trellis-agy-hooks-', (repo) => {
    initTempGitRepo(repo)
    runPython([APPLY_PY, '--target', repo, '--force', '--platform', 'antigravity'], ROOT_DIR)

    const hooksDir = path.join(repo, '.agents')
    const hook = (name) => path.join(hooksDir, 'hooks', name)
    const convId = 'conv-agy-2-001'
    const basePayload = {
      conversationId: convId,
      workspacePaths: [repo],
      cwd: repo,
      lastUserInput: 'implement feature',
    }

    // 1. SessionStart
    const ss = runHookJson(hook('session-start.py'), {
      ...basePayload,
      hookEventName: 'SessionStart',
    }, hooksDir)
    assert.deepEqual(Object.keys(ss), ['injectSteps'])
    assert.match(ss.injectSteps[0].systemMessage.systemMessage, /<session-context>/)
    assert.deepEqual(
      runHookJson(hook('session-start.py'), {
        ...basePayload,
        lastUserInput: '<!-- trellis-hook-injected -->\n# Implement Agent Task',
      }, hooksDir),
      {},
    )

    // 2. PreInvocation
    const pi0 = runHookJson(hook('inject-workflow-state.py'), {
      ...basePayload,
      hookEventName: 'PreInvocation',
      invocationNum: 0,
    }, hooksDir)
    assert.deepEqual(Object.keys(pi0), ['injectSteps'])
    assert.match(pi0.injectSteps[0].systemMessage.systemMessage, /<workflow-state>/)
    assert.deepEqual(
      runHookJson(hook('inject-workflow-state.py'), {
        ...basePayload,
        invocationNum: 1,
      }, hooksDir),
      {},
    )
    assert.deepEqual(
      runHookJson(hook('inject-workflow-state.py'), {
        ...basePayload,
        invocationNum: 0,
        lastUserInput: 'quick tweak no-trellis',
      }, hooksDir),
      {},
    )
    assert.deepEqual(
      runHookJson(hook('inject-workflow-state.py'), {
        ...basePayload,
        invocationNum: 0,
        lastUserInput: '<!-- trellis-hook-injected -->\n# Check Agent Task',
      }, hooksDir),
      {},
    )

    // 3. Shell ticket bridge for create/start/current/finish
    assert.deepEqual(
      runHookJson(hook('inject-shell-session-context.py'), {
        ...basePayload,
        toolCall: { name: 'run_command', args: { CommandLine: 'ls -la' } },
      }, hooksDir),
      {},
    )
    assert.equal(fs.existsSync(path.join(repo, '.trellis/.runtime/shell-tickets')), false)

    const taskPy = path.join(repo, '.trellis/scripts/task.py')
    assert.deepEqual(
      runHookJson(hook('inject-shell-session-context.py'), {
        ...basePayload,
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'python ./.trellis/scripts/task.py create "AGY Task"' },
        },
      }, hooksDir),
      {},
    )
    const ticketDir = path.join(repo, '.trellis/.runtime/shell-tickets')
    const tickets = fs.readdirSync(ticketDir).filter((f) => f.endsWith('.json'))
    assert.equal(tickets.length, 1)
    const ticket = JSON.parse(fs.readFileSync(path.join(ticketDir, tickets[0]), 'utf8'))
    assert.equal(ticket.context_key, `antigravity_${convId}`)
    assert.equal(ticket.subcommands[0].name, 'create')

    // Create task & verify AGY 2.0 creates empty implement.jsonl/check.jsonl AND ticket resolves task
    const created = runPython(
      [
        taskPy,
        'create',
        'AGY Task',
        '--slug',
        'agy-hook-task',
        '--description',
        'test agy hooks',
        '--work-type',
        'fullstack',
        '--task-type',
        'simple',
        '--base-branch',
        'main',
        '--no-start',
      ],
      repo,
    ).trim()
    assert.equal(fs.existsSync(path.join(repo, created, 'implement.jsonl')), true)
    assert.equal(fs.existsSync(path.join(repo, created, 'check.jsonl')), true)
    fs.writeFileSync(path.join(repo, 'docs-spec.md'), '# Spec Rule\n', 'utf8')
    runPython([taskPy, 'add-context', created, 'implement', 'docs-spec.md', 'spec'], repo)
    runPython([taskPy, 'add-context', created, 'check', 'docs-spec.md', 'spec'], repo)

    // Bind session via ticket on `task.py start` (without TRELLIS_CONTEXT_ID env)
    const envNoCtx = { ...process.env, PYTHONUTF8: '1' }
    delete envNoCtx.TRELLIS_CONTEXT_ID
    assert.deepEqual(
      runHookJson(hook('inject-shell-session-context.py'), {
        ...basePayload,
        toolCall: {
          name: 'run_command',
          args: { CommandLine: `python ./.trellis/scripts/task.py start ${created}` },
        },
      }, hooksDir),
      {},
    )
    execFileSync(PYTHON, [taskPy, 'start', created], { cwd: repo, env: envNoCtx, encoding: 'utf8' })
    assert.deepEqual(
      runHookJson(hook('inject-shell-session-context.py'), {
        ...basePayload,
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'python ./.trellis/scripts/task.py current --source' },
        },
      }, hooksDir),
      {},
    )
    const currentOut = execFileSync(PYTHON, [taskPy, 'current', '--source'], {
      cwd: repo,
      env: envNoCtx,
      encoding: 'utf8',
    })
    assert.match(currentOut, new RegExp(`session:antigravity_${convId}`))

    // 4. PreToolUse(invoke_subagent)
    for (const typeName of ['trellis-implement', 'trellis-check', 'trellis-research']) {
      const injected = runHookJson(hook('inject-subagent-context.py'), {
        ...basePayload,
        toolCall: {
          name: 'invoke_subagent',
          args: {
            TypeName: typeName,
            Prompt: `Active task: ${created}\nExecute ${typeName}`,
          },
        },
      }, hooksDir)
      assert.deepEqual(Object.keys(injected).sort(), ['decision', 'overwrite'])
      assert.equal(injected.decision, 'allow')
      assert.match(injected.overwrite.Prompt, /<!-- trellis-hook-injected -->/)
      if (typeName !== 'trellis-research') {
        assert.match(injected.overwrite.Prompt, /# Spec Rule/)
      }
      // Idempotent guard
      assert.deepEqual(
        runHookJson(hook('inject-subagent-context.py'), {
          ...basePayload,
          toolCall: {
            name: 'invoke_subagent',
            args: { TypeName: typeName, Prompt: injected.overwrite.Prompt },
          },
        }, hooksDir),
        {},
      )
    }

    assert.deepEqual(
      runHookJson(hook('inject-subagent-context.py'), {
        ...basePayload,
        toolCall: {
          name: 'invoke_subagent',
          args: { TypeName: 'browser', Prompt: 'open page' },
        },
      }, hooksDir),
      {},
    )
  })
})

test('bare .agents/skills does not trigger subagent jsonl creation', () => {
  withTempDir('trellis-bare-agents-skills-', (repo) => {
    initTempGitRepo(repo)
    const skillPath = path.join(repo, '.agents/skills/trellis-start/SKILL.md')
    fs.mkdirSync(path.dirname(skillPath), { recursive: true })
    fs.writeFileSync(skillPath, '# start\n', 'utf8')
    const created = runPython(
      [
        path.join(repo, '.trellis/scripts/task.py'),
        'create',
        'Inline Task',
        '--slug',
        'inline-task',
        '--description',
        'bare skills dir',
        '--work-type',
        'docs',
        '--task-type',
        'simple',
        '--base-branch',
        'main',
        '--no-start',
      ],
      repo,
    ).trim()
    assert.equal(fs.existsSync(path.join(repo, created, 'implement.jsonl')), false)
    assert.equal(fs.existsSync(path.join(repo, created, 'check.jsonl')), false)
  })
})

test('opencode 2.0 plugins support shell/subagent hooks, session.context, and idempotency', async () => {
  const ocRoot = path.join(KIT_DIR, 'overlay/.opencode')
  const { default: subagentPlugin } = await import(
    pathToFileURL(path.join(ocRoot, 'plugins/inject-subagent-context.js')).href
  )
  const { default: sessionStartPlugin } = await import(
    pathToFileURL(path.join(ocRoot, 'plugins/session-start.js')).href
  )
  const { default: workflowStatePlugin } = await import(
    pathToFileURL(path.join(ocRoot, 'plugins/inject-workflow-state.js')).href
  )
  const { prependEphemeralText } = await import(
    pathToFileURL(path.join(ocRoot, 'lib/context-visibility.js')).href
  )

  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-oc-v2-hooks-'))
  try {
    initTempGitRepo(repo)
    runPython([APPLY_PY, '--target', repo, '--force', '--platform', 'opencode'], ROOT_DIR)

    const taskPy = path.join(repo, '.trellis/scripts/task.py')
    const created = runPython(
      [
        taskPy,
        'create',
        'OC V2 Task',
        '--slug',
        'oc-v2-task',
        '--description',
        'test opencode v2 hooks',
        '--work-type',
        'backend',
        '--task-type',
        'simple',
        '--base-branch',
        'main',
        '--no-start',
      ],
      repo,
    ).trim()
    fs.writeFileSync(path.join(repo, 'oc-spec.md'), '# OC V2 Spec\n', 'utf8')
    runPython([taskPy, 'add-context', created, 'implement', 'oc-spec.md', 'spec'], repo)
    runPython([taskPy, 'add-context', created, 'check', 'oc-spec.md', 'spec'], repo)

    const sessionId = 'ses_ocv2hook'
    const envWithOc = { ...process.env, PYTHONUTF8: '1', OPENCODE_SESSION_ID: sessionId }
    delete envWithOc.TRELLIS_CONTEXT_ID
    execFileSync(PYTHON, [taskPy, 'start', created], { cwd: repo, env: envWithOc, encoding: 'utf8' })

    const toolHooks = []
    const sessionHooks = []
    const makeApi = (hooks) => ({
      location: { directory: repo },
      tool: { hook: async (name, fn) => hooks.push({ name, fn }) },
      session: { hook: async (name, fn) => hooks.push({ name, fn }) },
    })

    await subagentPlugin.setup(makeApi(toolHooks))
    const execBefore = toolHooks.find((h) => h.name === 'execute.before')?.fn
    assert.ok(execBefore)

    // V2 shell injects TRELLIS_CONTEXT_ID
    const shellEvent = { tool: 'shell', sessionID: sessionId, input: { command: 'echo hi' } }
    execBefore(shellEvent)
    assert.match(shellEvent.input.command, /TRELLIS_CONTEXT_ID/)
    assert.match(shellEvent.input.command, new RegExp(`opencode_${sessionId}`))

    // V1 bash compat
    const bashEvent = { tool: 'bash', sessionID: sessionId, input: { command: 'echo v1' } }
    execBefore(bashEvent)
    assert.match(bashEvent.input.command, new RegExp(`opencode_${sessionId}`))

    // V2 subagent with agent field + idempotency
    for (const agent of ['trellis-implement', 'trellis-check', 'trellis-research']) {
      const subEvent = {
        tool: 'subagent',
        sessionID: sessionId,
        input: { agent, prompt: `Active task: ${created}\nRun ${agent}` },
      }
      execBefore(subEvent)
      assert.match(subEvent.input.prompt, /<!-- trellis-hook-injected -->/)
      if (agent !== 'trellis-research') {
        assert.match(subEvent.input.prompt, /# OC V2 Spec/)
      }
      const once = subEvent.input.prompt
      execBefore(subEvent)
      assert.equal(subEvent.input.prompt, once)
    }

    // V1 task + subagent_type compat
    const taskEvent = {
      tool: 'task',
      sessionID: sessionId,
      input: { subagent_type: 'trellis-implement', prompt: `Active task: ${created}\nLegacy` },
    }
    execBefore(taskEvent)
    assert.match(taskEvent.input.prompt, /<!-- trellis-hook-injected -->/)
    assert.match(taskEvent.input.prompt, /# OC V2 Spec/)

    // V2 session.context plugins push into event.system
    await sessionStartPlugin.setup(makeApi(sessionHooks))
    await workflowStatePlugin.setup(makeApi(sessionHooks))
    const prevNonInt = process.env.OPENCODE_NON_INTERACTIVE
    delete process.env.OPENCODE_NON_INTERACTIVE
    try {
      const ctxEvent = {
        sessionID: sessionId,
        agent: 'build',
        system: [],
        messages: [{ role: 'user', content: [{ type: 'text', text: 'continue work' }] }],
      }
      for (const h of sessionHooks) {
        if (h.name === 'context') h.fn(ctxEvent)
      }
      const joined = ctxEvent.system.map((item) => item.text).join('\n')
      assert.match(joined, /<session-context>/)
      assert.match(joined, /<workflow-state>/)
    } finally {
      if (prevNonInt !== undefined) process.env.OPENCODE_NON_INTERACTIVE = prevNonInt
    }

    // prependEphemeralText V2 {role, content} clones without mutating original
    const origContent = [{ type: 'text', text: 'hello' }]
    const origMsg = { role: 'user', content: origContent }
    const msgs = [origMsg]
    assert.equal(prependEphemeralText(msgs, 'ephemeral'), true)
    assert.equal(origContent.length, 1)
    assert.equal(origMsg.content.length, 1)
    assert.equal(msgs[0].content.length, 2)
    assert.deepEqual(msgs[0].content[0], { type: 'text', text: 'ephemeral' })
  } finally {
    fs.rmSync(repo, { recursive: true, force: true })
  }
})

test('opencode OPENCODE_SESSION_ID, cli_adapter v2 flags, apply assets, and registry match', async () => {
  const { TrellisContext } = await import(
    pathToFileURL(path.join(KIT_DIR, 'overlay/.opencode/lib/trellis-context.js')).href
  )

  withTempDir('trellis-oc-env-', (repo) => {
    initTempGitRepo(repo)
    const taskPy = path.join(repo, '.trellis/scripts/task.py')
    const created = runPython(
      [
        taskPy,
        'create',
        'Env Session Task',
        '--slug',
        'env-session-task',
        '--description',
        'test OPENCODE_SESSION_ID',
        '--work-type',
        'backend',
        '--task-type',
        'simple',
        '--base-branch',
        'main',
        '--no-start',
      ],
      repo,
    ).trim()

    const sessionId = 'ses_test123'
    const envWithOc = { ...process.env, PYTHONUTF8: '1', OPENCODE_SESSION_ID: sessionId }
    delete envWithOc.TRELLIS_CONTEXT_ID

    execFileSync(PYTHON, [taskPy, 'start', created], { cwd: repo, env: envWithOc, encoding: 'utf8' })
    const currentOut = execFileSync(PYTHON, [taskPy, 'current', '--source'], {
      cwd: repo,
      env: envWithOc,
      encoding: 'utf8',
    })
    assert.match(currentOut, new RegExp(`session:opencode_${sessionId}`))

    const prevCtx = process.env.TRELLIS_CONTEXT_ID
    const prevOc = process.env.OPENCODE_SESSION_ID
    delete process.env.TRELLIS_CONTEXT_ID
    process.env.OPENCODE_SESSION_ID = sessionId
    try {
      const ctx = new TrellisContext(repo)
      assert.equal(ctx.getContextKey(), `opencode_${sessionId}`)
      assert.equal(ctx.getActiveTask().taskPath, created)
    } finally {
      if (prevCtx !== undefined) process.env.TRELLIS_CONTEXT_ID = prevCtx
      if (prevOc === undefined) delete process.env.OPENCODE_SESSION_ID
      else process.env.OPENCODE_SESSION_ID = prevOc
    }

    // cli_adapter opencode v2 flags
    const adapterOut = runPython(
      [
        '-c',
        `import json, sys; sys.path.insert(0, ${JSON.stringify(path.join(ROOT_DIR, '.trellis/scripts'))}); from common.cli_adapter import CLIAdapter; a = CLIAdapter("opencode"); print(json.dumps({"cmd": a.build_run_command("plan", "hi", session_id="ses_1", skip_permissions=True, verbose=True), "supportsCreate": a.supports_session_id_on_create}))`,
      ],
      ROOT_DIR,
    )
    const adapterInfo = JSON.parse(adapterOut)
    assert.equal(adapterInfo.supportsCreate, true)
    assert.ok(adapterInfo.cmd.includes('--auto'))
    assert.ok(adapterInfo.cmd.includes('--session'))
    assert.ok(adapterInfo.cmd.includes('ses_1'))
    assert.ok(adapterInfo.cmd.includes('--log-level'))
    assert.ok(adapterInfo.cmd.includes('debug'))
    assert.ok(adapterInfo.cmd.includes('--print-logs'))
    assert.ok(adapterInfo.cmd.includes('--standalone'))

    // apply.py --platform opencode installs all V2 assets + registry metadata
    runPython([APPLY_PY, '--target', repo, '--force', '--platform', 'opencode'], ROOT_DIR)
    for (const rel of [
      '.opencode/plugins/session-start.js',
      '.opencode/plugins/inject-workflow-state.js',
      '.opencode/plugins/inject-subagent-context.js',
      '.opencode/lib/context-visibility.js',
      '.opencode/lib/session-utils.js',
      '.opencode/lib/trellis-context.js',
      '.opencode/agents/trellis-implement.md',
      '.opencode/agents/trellis-check.md',
      '.opencode/agents/trellis-research.md',
      '.opencode/commands/trellis/start.md',
      '.opencode/package.json',
      '.opencode/skills/trellis-task-state/SKILL.md',
    ]) {
      assert.equal(fs.existsSync(path.join(repo, rel)), true, `missing ${rel}`)
    }
    const startCmd = fs.readFileSync(path.join(repo, '.opencode/commands/trellis/start.md'), 'utf8')
    assert.match(startCmd, /OpenCode 2\.0 loads SessionStart context automatically/)
    assert.doesNotMatch(startCmd, /This platform has no session-start hook/)
    const pkg = JSON.parse(fs.readFileSync(path.join(repo, '.opencode/package.json'), 'utf8'))
    assert.ok(pkg.dependencies?.['@opencode/plugin'])
    assert.equal(pkg.dependencies?.['@opencode-ai/plugin'], undefined)
    for (const name of ['trellis-implement.md', 'trellis-check.md', 'trellis-research.md']) {
      const text = fs.readFileSync(path.join(repo, '.opencode/agents', name), 'utf8')
      assert.match(text, /^permissions:/m)
      assert.doesNotMatch(text, /^permission:/m)
    }

    const registry = JSON.parse(
      fs.readFileSync(path.join(KIT_DIR, 'platforms/registry.json'), 'utf8'),
    )
    const oc = registry.platforms.opencode
    assert.equal(oc.capabilities.agents, true)
    assert.equal(oc.capabilities.hooks, true)
    assert.equal(oc.commandPrefix, '/trellis/')
    assert.equal(oc.paths.agents, '.opencode/agents')
    assert.equal(oc.paths.plugins, '.opencode/plugins')
  })
})
