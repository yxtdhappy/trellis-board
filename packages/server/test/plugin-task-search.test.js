import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTaskService } from '../plugins/task-service.js'
import { makeWorkspace, openPluginDatabase } from '@trellis-board/test-support/plugin-runtime.js'

function makeRepo(name, tasks = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `trellis-search-${name}-`))
  for (const [relativeDir, task] of Object.entries(tasks)) {
    const dir = path.join(root, '.trellis', 'tasks', relativeDir)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify(task, null, 2))
  }
  return root
}

function makeDb() {
  const workspace = makeWorkspace()
  return {
    db: openPluginDatabase(workspace),
    cleanup() {
      fs.rmSync(workspace.root, { recursive: true, force: true })
    },
  }
}

function seedTaskSpace(db, { projectId = 'repo', spaceId = 'space', now }) {
  db.prepare(
    `INSERT INTO team(id, name, slug, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run('team', 'Team', 'team', 'active', now, now)
  db.prepare(
    `INSERT INTO sync_project(
       id, name, remote_url, remote_identity_hash, baseline_branch,
       owner_team_id, status, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    projectId,
    'Repo',
    'https://example.com/repo.git',
    `hash-${projectId}`,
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
  ).run(spaceId, projectId, 'main', 'active', 1, 1, now, now)
}

function insertIndexRow(db, { projectId, spaceId, relativeDir, title, archived, now }) {
  db.prepare(
    `INSERT INTO sync_task_index(
       task_space_id, project_id, task_key, execution_task_key, relative_dir, branch_name,
       title, search_text, archived, priority, derived_stage, attention_flags_json,
       group_key, group_role, task_version, board_version, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    spaceId,
    projectId,
    `${projectId}::${relativeDir}`,
    `${spaceId}::${relativeDir}`,
    relativeDir,
    'main',
    title,
    `${title} ${relativeDir}`,
    archived ? 1 : 0,
    'P2',
    'in_progress',
    '[]',
    `${projectId}::${relativeDir}`,
    'parent',
    'v1',
    'v1',
    now,
  )
}

test('task/search 从索引读取归档任务并解析 uid', () => {
  const fixture = makeDb()
  const now = new Date().toISOString()
  try {
    seedTaskSpace(fixture.db, { now })
    insertIndexRow(fixture.db, {
      projectId: 'repo',
      spaceId: 'space',
      relativeDir: '12-01-active',
      title: 'Active task',
      archived: false,
      now,
    })
    insertIndexRow(fixture.db, {
      projectId: 'repo',
      spaceId: 'space',
      relativeDir: 'archive/2026-09/12-01-old',
      title: 'Archived task',
      archived: true,
      now,
    })
    fixture.db
      .prepare(
        `INSERT INTO sync_task_space_file(
           task_space_id, relative_path, revision, sha256, content_text, deleted,
           task_id, task_dir, updated_at
         ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      )
      .run(
        'space',
        '12-01-active/task.json',
        1,
        'sha-active',
        JSON.stringify({ id: '12-01-active', uid: 'uid-active' }),
        '12-01-active',
        '12-01-active',
        now,
      )
    fixture.db
      .prepare(
        `INSERT INTO sync_archive_file(
           task_space_id, relative_path, blob_oid, sha256, content_text,
           task_id, task_dir, source_head, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'space',
        'archive/2026-09/12-01-old/task.json',
        'blob',
        'sha-old',
        JSON.stringify({ id: '12-01-old', uid: 'uid-old' }),
        '12-01-old',
        'archive/2026-09/12-01-old',
        'head',
        now,
      )

    const service = createTaskService({
      repositories: [{ id: 'repo', name: 'Repo', path: '/tmp/does-not-matter' }],
      db: fixture.db,
    })
    const all = service.search({ repositoryId: 'repo', includeArchived: true })
    assert.equal(all.items.length, 2)
    const archived = all.items.find((item) => item.archived)
    assert.equal(archived.taskKey, 'repo::archive/2026-09/12-01-old')
    assert.equal(archived.taskUid, 'uid-old')

    const activeOnly = service.search({ repositoryId: 'repo' })
    assert.deepEqual(
      activeOnly.items.map((item) => item.taskKey),
      ['repo::12-01-active'],
    )
    assert.equal(activeOnly.items[0].taskUid, 'uid-active')
  } finally {
    fixture.db.close()
    fixture.cleanup()
  }
})

test('task/search 索引为空时回退文件列表', () => {
  const repo = makeRepo('fallback', {
    '12-01-alpha': { id: '12-01-alpha', uid: 'uid-alpha', title: 'Alpha', status: 'planning' },
  })
  const fixture = makeDb()
  try {
    const service = createTaskService({
      repositories: [{ id: 'repo', name: 'Repo', path: repo }],
      db: fixture.db,
    })
    const page = service.search({ repositoryId: 'repo', query: 'Alpha' })
    assert.equal(page.items.length, 1)
    assert.equal(page.items[0].taskUid, 'uid-alpha')
  } finally {
    fixture.db.close()
    fixture.cleanup()
    fs.rmSync(repo, { recursive: true, force: true })
  }
})
