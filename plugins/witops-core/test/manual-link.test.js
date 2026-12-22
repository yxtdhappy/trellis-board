import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createHarness,
  createHostTestContext,
  startHttpServer,
} from '@trellis-board/test-support/plugin-runtime.js'
import {
  createTaskRepository,
  createWitopsFixture,
  pluginConfig,
} from './fixtures/witops-fixture.js'

const PLUGIN_ID = 'witops-core'
const PLUGIN_MODULE = fileURLToPath(new URL('../index.js', import.meta.url))

async function setup() {
  const fixture = await createWitopsFixture()
  const repo = createTaskRepository()
  const host = createHostTestContext()
  const harness = await createHarness({
    plugins: [
      {
        id: PLUGIN_ID,
        module: PLUGIN_MODULE,
        enabled: true,
        config: pluginConfig({ baseUrl: fixture.baseUrl }),
      },
    ],
    repositories: repo.repositories,
    actorContext: host.actorContext,
    localActor: host.localActor,
    sessionResolver: host.sessionResolver,
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  return {
    fixture,
    repo,
    harness,
    http,
    async cleanup() {
      await http.close()
      await harness.cleanup()
      fs.rmSync(repo.root, { recursive: true, force: true })
      await fixture.close()
    },
  }
}

async function call(context, pathname, options = {}) {
  const response = await fetch(`${context.http.baseUrl}/api/plugins/${PLUGIN_ID}${pathname}`, {
    method: options.method || 'GET',
    headers: { 'content-type': 'application/json' },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, text, json }
}

function writeTask(repoRoot, relativeDir, task) {
  const dir = path.join(repoRoot, '.trellis', 'tasks', relativeDir)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify(task, null, 2))
  return path.join(dir, 'task.json')
}

function readTask(repoRoot, relativeDir) {
  return JSON.parse(
    fs.readFileSync(path.join(repoRoot, '.trellis', 'tasks', relativeDir, 'task.json'), 'utf8'),
  )
}

function seedTaskIndex(db, { relativeDir, title, uid, archived }) {
  const now = new Date().toISOString()
  if (!db.prepare(`SELECT id FROM team WHERE id = 'team'`).get()) {
    db.prepare(
      `INSERT INTO team(id, name, slug, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run('team', 'Team', 'team', 'active', now, now)
  }
  if (!db.prepare(`SELECT id FROM sync_project WHERE id = 'repo'`).get()) {
    db.prepare(
      `INSERT INTO sync_project(
         id, name, remote_url, remote_identity_hash, baseline_branch,
         owner_team_id, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'repo',
      'Repo',
      'https://example.com/repo.git',
      'hash-repo',
      'main',
      'team',
      'active',
      now,
      now,
    )
    db.prepare(
      `INSERT INTO sync_task_space(
         id, project_id, branch_name, status, revision, indexed_revision, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('space', 'repo', 'main', 'active', 1, 1, now, now)
  }
  db.prepare(
    `INSERT INTO sync_task_index(
       task_space_id, project_id, task_key, execution_task_key, relative_dir, branch_name,
       title, search_text, archived, priority, derived_stage, attention_flags_json,
       group_key, group_role, task_version, board_version, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'space',
    'repo',
    `repo::${relativeDir}`,
    `space::${relativeDir}`,
    relativeDir,
    'main',
    title,
    `${title} ${relativeDir}`,
    archived ? 1 : 0,
    'P2',
    'in_progress',
    '[]',
    `repo::${relativeDir}`,
    'parent',
    'v1',
    'v1',
    now,
  )
  const content = JSON.stringify({ id: path.basename(relativeDir), uid, title, meta: {} })
  if (archived) {
    db.prepare(
      `INSERT INTO sync_archive_file(
         task_space_id, relative_path, blob_oid, sha256, content_text,
         task_id, task_dir, source_head, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'space',
      `${relativeDir}/task.json`,
      'blob',
      'sha',
      content,
      path.basename(relativeDir),
      relativeDir,
      'head',
      now,
    )
  } else {
    db.prepare(
      `INSERT INTO sync_task_space_file(
         task_space_id, relative_path, revision, sha256, content_text, deleted,
         task_id, task_dir, updated_at
       ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    ).run(
      'space',
      `${relativeDir}/task.json`,
      1,
      'sha',
      content,
      path.basename(relativeDir),
      relativeDir,
      now,
    )
  }
}

test('手动关联：活跃任务写 DB 并镜像 task.json，解绑时回滚', async () => {
  const context = await setup()
  try {
    writeTask(context.repo.repositoryPath, '12-01-active', {
      id: '12-01-active',
      uid: 'uid-active',
      title: '活跃任务',
      status: 'planning',
      meta: {},
    })
    seedTaskIndex(context.harness.db, {
      relativeDir: '12-01-active',
      title: '活跃任务',
      uid: 'uid-active',
      archived: false,
    })

    const listed = await call(context, '/trellis-tasks?includeArchived=1')
    assert.equal(listed.status, 200)
    assert.equal(listed.json.items.length, 1)
    assert.equal(listed.json.items[0].taskUid, 'uid-active')

    const linked = await call(context, '/link', {
      method: 'POST',
      body: { type: 4, id: '10001', taskKey: 'repo::12-01-active' },
    })
    assert.equal(linked.status, 200, linked.text)
    assert.equal(linked.json.syncStatus, 'mirrored')
    assert.equal(linked.json.link.archived, false)

    const row = context.harness.db
      .prepare(`SELECT * FROM task_external_ref WHERE ref = 'workitem:10001'`)
      .get()
    assert.equal(row.task_uid, 'uid-active')
    assert.equal(row.archived, 0)

    const mirrored = readTask(context.repo.repositoryPath, '12-01-active')
    assert.equal(mirrored.meta.witops.businessId, '10001')
    assert.equal(mirrored.meta.external[0].namespace, 'witops@prod')
    assert.equal(mirrored.meta.external[0].ref, 'workitem:10001')

    const unlinked = await call(context, '/link', {
      method: 'DELETE',
      body: { type: 4, id: '10001' },
    })
    assert.equal(unlinked.status, 200, unlinked.text)
    assert.equal(unlinked.json.removed, true)
    const revoked = context.harness.db
      .prepare(`SELECT state FROM task_external_ref WHERE ref = 'workitem:10001'`)
      .get()
    assert.equal(revoked.state, 'revoked')

    const restored = readTask(context.repo.repositoryPath, '12-01-active')
    assert.equal(restored.meta.witops, undefined)
    assert.deepEqual(restored.meta.external, [])
  } finally {
    await context.cleanup()
  }
})

test('手动关联：任务已占用或条目已关联时返回 409', async () => {
  const context = await setup()
  try {
    writeTask(context.repo.repositoryPath, '12-01-active', {
      id: '12-01-active',
      uid: 'uid-active',
      title: '活跃任务',
      status: 'planning',
      meta: {},
    })
    writeTask(context.repo.repositoryPath, '12-01-other', {
      id: '12-01-other',
      uid: 'uid-other',
      title: '另一个任务',
      status: 'planning',
      meta: {},
    })

    const first = await call(context, '/link', {
      method: 'POST',
      body: { type: 4, id: '10001', taskKey: 'repo::12-01-active' },
    })
    assert.equal(first.status, 200, first.text)

    const taskOccupied = await call(context, '/link', {
      method: 'POST',
      body: { type: 2, id: '40001', taskKey: 'repo::12-01-active' },
    })
    assert.equal(taskOccupied.status, 409)
    assert.equal(taskOccupied.json.code, 'TRELLIS_TASK_OCCUPIED')

    const itemLinked = await call(context, '/link', {
      method: 'POST',
      body: { type: 4, id: '10001', taskKey: 'repo::12-01-other' },
    })
    assert.equal(itemLinked.status, 409)
    assert.equal(itemLinked.json.code, 'WITOPS_ITEM_LINKED')
    assert.equal(itemLinked.json.detail.taskKey, 'repo::12-01-active')
  } finally {
    await context.cleanup()
  }
})

test('手动关联：归档任务只写 DB，不写 task.json，解绑可撤销', async () => {
  const context = await setup()
  try {
    const archivedDir = 'archive/2026-09/12-01-old'
    seedTaskIndex(context.harness.db, {
      relativeDir: archivedDir,
      title: '归档任务',
      uid: 'uid-old',
      archived: true,
    })

    const listed = await call(context, '/trellis-tasks?includeArchived=1&query=归档')
    assert.equal(listed.status, 200, listed.text)
    assert.equal(listed.json.items.length, 1)
    assert.equal(listed.json.items[0].archived, true)
    assert.equal(listed.json.items[0].taskUid, 'uid-old')

    const linked = await call(context, '/link', {
      method: 'POST',
      body: { type: 4, id: '10001', taskKey: `repo::${archivedDir}` },
    })
    assert.equal(linked.status, 200, linked.text)
    assert.equal(linked.json.syncStatus, 'db-only')
    assert.equal(linked.json.link.archived, true)

    const row = context.harness.db
      .prepare(`SELECT * FROM task_external_ref WHERE ref = 'workitem:10001'`)
      .get()
    assert.equal(row.task_uid, 'uid-old')
    assert.equal(row.archived, 1)
    assert.equal(
      fs.existsSync(path.join(context.repo.repositoryPath, '.trellis', 'tasks', archivedDir)),
      false,
    )

    const unlinked = await call(context, '/link', {
      method: 'DELETE',
      body: { type: 4, id: '10001' },
    })
    assert.equal(unlinked.status, 200, unlinked.text)
    assert.equal(unlinked.json.removed, true)
  } finally {
    await context.cleanup()
  }
})

test('手动关联：任务已被外部引用占用时返回 409 并带占用方', async () => {
  const context = await setup()
  try {
    writeTask(context.repo.repositoryPath, '12-01-active', {
      id: '12-01-active',
      uid: 'uid-active',
      title: '活跃任务',
      status: 'planning',
      meta: {},
    })
    context.harness.db
      .prepare(
        `INSERT INTO task_external_ref(
           id, task_uid, project_id, task_space_id, namespace, ref, state,
           task_key, payload_json, legacy, archived, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, '{}', 0, 0, ?, ?)`,
      )
      .run(
        'ref-1',
        'uid-active',
        'repo',
        'space',
        'witops@prod',
        'workitem:40001',
        'repo::12-01-active',
        new Date().toISOString(),
        new Date().toISOString(),
      )

    const response = await call(context, '/link', {
      method: 'POST',
      body: { type: 4, id: '10001', taskKey: 'repo::12-01-active' },
    })
    assert.equal(response.status, 409)
    assert.equal(response.json.code, 'TRELLIS_TASK_OCCUPIED')
    assert.equal(response.json.detail.ref, 'workitem:40001')
  } finally {
    await context.cleanup()
  }
})
