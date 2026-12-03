import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const taskPy = path.join(repoRoot, '.trellis', 'scripts', 'task.py')
const python = process.env.PYTHON || 'python3'

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function hasPython() {
  const probe = spawnSync(python, ['--version'], { encoding: 'utf8' })
  return probe.status === 0
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-task-uid-'))
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'user.name', 'Test'])
  fs.mkdirSync(path.join(dir, '.trellis'), { recursive: true })
  fs.cpSync(path.join(repoRoot, '.trellis', 'scripts'), path.join(dir, '.trellis', 'scripts'), {
    recursive: true,
  })
  fs.writeFileSync(path.join(dir, '.trellis', '.developer'), 'tester\n')
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n')
  git(dir, ['add', 'README.md', '.trellis'])
  git(dir, ['commit', '-qm', 'chore: base'])
  return dir
}

function runTask(cwd, args, expectedStatus = 0) {
  const result = spawnSync(python, [taskPy, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, TRELLIS_DEVELOPER: 'tester' },
  })
  assert.equal(
    result.status,
    expectedStatus,
    `task.py ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`,
  )
  return result
}

function findTaskDir(dir, slug) {
  const tasksRoot = path.join(dir, '.trellis', 'tasks')
  const matches = fs
    .readdirSync(tasksRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.endsWith(`-${slug}`))
    .map((entry) => entry.name)
  assert.equal(matches.length, 1, `expected 1 task dir for slug ${slug}, got ${matches.join(', ')}`)
  return matches[0]
}

function readTaskFile(dir, relativeDir) {
  return JSON.parse(
    fs.readFileSync(path.join(dir, '.trellis', 'tasks', relativeDir, 'task.json'), 'utf8'),
  )
}

function writeTaskFile(dir, relativeDir, data) {
  fs.writeFileSync(
    path.join(dir, '.trellis', 'tasks', relativeDir, 'task.json'),
    `${JSON.stringify(data, null, 2)}\n`,
  )
}

test('task.py create 写入 uuidv7 形式的 uid', { skip: !hasPython() }, () => {
  const dir = makeRepo()
  try {
    runTask(dir, [
      'create',
      'Uid smoke',
      '--slug',
      'uid-smoke',
      '--description',
      'uid smoke test',
      '--work-type',
      'backend',
      '--task-type',
      'simple',
      '--no-start',
    ])
    const relativeDir = findTaskDir(dir, 'uid-smoke')
    const task = readTaskFile(dir, relativeDir)
    assert.match(task.uid, UUID_V7)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('migrate-uid 只补缺失的 uid，且幂等', { skip: !hasPython() }, () => {
  const dir = makeRepo()
  try {
    runTask(dir, [
      'create',
      'Legacy',
      '--slug',
      'legacy-uid',
      '--description',
      'legacy uid test',
      '--work-type',
      'backend',
      '--task-type',
      'simple',
      '--no-start',
    ])
    const relativeDir = findTaskDir(dir, 'legacy-uid')
    const task = readTaskFile(dir, relativeDir)
    delete task.uid
    writeTaskFile(dir, relativeDir, task)

    const dry = runTask(dir, ['migrate-uid', '--dry-run'])
    assert.match(dry.stdout, /would assign=1/)
    assert.equal(readTaskFile(dir, relativeDir).uid, undefined)

    runTask(dir, ['migrate-uid'])
    const migrated = readTaskFile(dir, relativeDir)
    assert.match(migrated.uid, UUID_V7)

    const second = runTask(dir, ['migrate-uid'])
    assert.match(second.stdout, /assigned=0/)
    assert.equal(readTaskFile(dir, relativeDir).uid, migrated.uid)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test(
  'migrate-external 把 meta.witops 转成 meta.external 且不重复追加',
  { skip: !hasPython() },
  () => {
    const dir = makeRepo()
    try {
      runTask(dir, [
        'create',
        'Witops link',
        '--slug',
        'witops-link',
        '--description',
        'meta external test',
        '--work-type',
        'backend',
        '--task-type',
        'simple',
        '--no-start',
      ])
      const relativeDir = findTaskDir(dir, 'witops-link')
      const task = readTaskFile(dir, relativeDir)
      task.meta = {
        witops: { type: 4, businessId: 173768, code: 'T173768' },
      }
      writeTaskFile(dir, relativeDir, task)

      const dry = runTask(dir, ['migrate-external', '--dry-run'])
      assert.match(dry.stdout, /would update=1/)
      assert.equal(readTaskFile(dir, relativeDir).meta.external, undefined)

      runTask(dir, ['migrate-external'])
      const migrated = readTaskFile(dir, relativeDir)
      assert.deepEqual(migrated.meta.external, [
        { namespace: 'witops@prod', ref: 'workitem:173768', payload: { code: 'T173768' } },
      ])
      assert.deepEqual(migrated.meta.witops, { type: 4, businessId: 173768, code: 'T173768' })

      const second = runTask(dir, ['migrate-external'])
      assert.match(second.stdout, /updated=0/)
      assert.equal(readTaskFile(dir, relativeDir).meta.external.length, 1)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  },
)

test('需求类 meta.witops 生成 story 前缀的 ref', { skip: !hasPython() }, () => {
  const dir = makeRepo()
  try {
    runTask(dir, [
      'create',
      'Story link',
      '--slug',
      'story-link',
      '--description',
      'story ref test',
      '--work-type',
      'backend',
      '--task-type',
      'simple',
      '--no-start',
    ])
    const relativeDir = findTaskDir(dir, 'story-link')
    const task = readTaskFile(dir, relativeDir)
    task.meta = { witops: { type: 3, businessId: 35872, storyId: 35872, storyCode: 'R35872' } }
    writeTaskFile(dir, relativeDir, task)

    runTask(dir, ['migrate-external', '--namespace', 'witops@test'])
    const migrated = readTaskFile(dir, relativeDir)
    assert.deepEqual(migrated.meta.external, [
      { namespace: 'witops@test', ref: 'story:35872', payload: { code: 'R35872' } },
    ])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
