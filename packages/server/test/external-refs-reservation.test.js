import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createTeamRuntime } from '../team/http.js'
import { deriveTaskExternalRefs } from '../team/external-refs/derive.js'
import {
  claimExternalRef,
  findExternalRef,
} from '../team/external-refs/service.js'
import {
  listExternalRefConflicts,
  resolveExternalRefConflict,
  sweepExpiredReservations,
} from '../team/external-refs/reservations.js'

const LOGGER = { info() {}, warn() {}, error() {} }

async function withRuntime(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-extref-reservation-'))
  const dataDir = path.join(root, 'data')
  const runtime = await createTeamRuntime({
    config: {
      mode: 'team',
      bindHost: '127.0.0.1',
      port: 0,
      publicUrl: new URL('http://127.0.0.1:4322'),
      publicOrigin: 'http://127.0.0.1:4322',
      sessionTtlMs: 60_000,
      agentStaleMs: 60_000,
      cookieSecure: false,
      trustProxy: false,
      allowLocalGitRemotes: false,
    },
    databaseFile: path.join(dataDir, 'board.sqlite'),
    dataDir,
    logger: LOGGER,
    requireAdmin: false,
    enablePolling: false,
  })
  await runtime.start()
  const now = new Date().toISOString()
  runtime.db
    .prepare(
      "INSERT INTO team(id, name, slug, status, created_at, updated_at) VALUES ('team-1','团队一','team-1','active',?,?)",
    )
    .run(now, now)
  runtime.db
    .prepare(`
      INSERT INTO repositories(id, name, path, path_key, position, created_at, updated_at)
      VALUES ('project-1', '项目一', '/tmp/project-1', '/tmp/project-1', 0, ?, ?)
    `)
    .run(now, now)
  try {
    await fn(runtime)
  } finally {
    await runtime.stop()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

const base = { projectId: 'project-1', taskSpaceId: 'space-1' }

test('预占过期后新任务可以认领，旧行被回收', async () => {
  await withRuntime(async ({ db }) => {
    const reserved = claimExternalRef(db, {
      ...base,
      namespace: 'witops@prod',
      ref: 'workitem:T1',
      taskUid: 'task-a',
      ttlSeconds: 60,
    })
    assert.equal(reserved.link.state, 'reserved')

    db.prepare('UPDATE task_external_ref SET reservation_expires_at = ? WHERE id = ?').run(
      '2000-01-01T00:00:00.000Z',
      reserved.link.id,
    )

    const taken = claimExternalRef(db, {
      ...base,
      namespace: 'witops@prod',
      ref: 'workitem:T1',
      taskUid: 'task-b',
    })
    assert.equal(taken.created, true)
    assert.equal(taken.link.taskUid, 'task-b')
    assert.equal(taken.link.state, 'active')

    const expired = db
      .prepare(
        "SELECT state FROM task_external_ref WHERE task_uid = 'task-a' AND ref = 'workitem:T1'",
      )
      .get()
    assert.equal(expired.state, 'revoked')
  })
})

test('sweepExpiredReservations 清理过期预占', async () => {
  await withRuntime(async ({ db }) => {
    const reserved = claimExternalRef(db, {
      ...base,
      namespace: 'witops@prod',
      ref: 'workitem:T2',
      taskUid: 'task-a',
      ttlSeconds: 60,
    })
    db.prepare('UPDATE task_external_ref SET reservation_expires_at = ? WHERE id = ?').run(
      '2000-01-01T00:00:00.000Z',
      reserved.link.id,
    )
    assert.deepEqual(sweepExpiredReservations(db), { expired: 1 })
    assert.equal(findExternalRef(db, { namespace: 'witops@prod', ref: 'workitem:T2' }), null)
  })
})

test('两个任务派生声明同一外部内容时进入 conflict，裁决后只剩一条 active', async () => {
  await withRuntime(async ({ db }) => {
    const content = (taskUid, ref) =>
      JSON.stringify({ uid: taskUid, meta: { external: [{ namespace: 'witops@prod', ref }] } })

    deriveTaskExternalRefs(db, {
      taskUid: 'task-a',
      projectId: 'project-1',
      taskSpaceId: 'space-1',
      contentText: content('task-a', 'workitem:T3'),
      timestamp: new Date().toISOString(),
    })
    deriveTaskExternalRefs(db, {
      taskUid: 'task-b',
      projectId: 'project-1',
      taskSpaceId: 'space-1',
      contentText: content('task-b', 'workitem:T3'),
      timestamp: new Date().toISOString(),
    })

    const conflicts = listExternalRefConflicts(db, { projectId: 'project-1' })
    assert.equal(conflicts.length, 2)
    assert.deepEqual(conflicts.map((item) => item.taskUid).sort(), ['task-a', 'task-b'])

    const keep = conflicts.find((item) => item.taskUid === 'task-a')
    const resolved = resolveExternalRefConflict(db, { id: keep.id, action: 'keep' })
    assert.equal(resolved.link.state, 'active')
    assert.equal(resolved.link.taskUid, 'task-a')
    assert.equal(resolved.revoked, 1)

    const live = findExternalRef(db, { namespace: 'witops@prod', ref: 'workitem:T3' })
    assert.equal(live.taskUid, 'task-a')
    assert.equal(listExternalRefConflicts(db, { projectId: 'project-1' }).length, 0)
  })
})

test('并发认领由唯一索引兜底：后写者拿到 409 冲突', async () => {
  await withRuntime(async ({ db }) => {
    const first = claimExternalRef(db, {
      ...base,
      namespace: 'witops@prod',
      ref: 'workitem:T4',
      taskUid: 'task-a',
    })
    assert.equal(first.created, true)
    assert.throws(
      () =>
        claimExternalRef(db, {
          ...base,
          namespace: 'witops@prod',
          ref: 'workitem:T4',
          taskUid: 'task-b',
        }),
      (error) => error.status === 409 && error.code === 'EXTERNAL_REF_CONFLICT',
    )

    // 直接绕过 service 插入同键：数据库唯一索引必须拒绝。
    assert.throws(
      () =>
        db
          .prepare(`
          INSERT INTO task_external_ref(
            id, task_uid, project_id, task_space_id, namespace, ref, state,
            payload_json, legacy, archived, created_at, updated_at
          ) VALUES ('dup','task-c','project-1','space-1','witops@prod','workitem:T4','active','{}',0,0,?,?)
        `)
          .run(new Date().toISOString(), new Date().toISOString()),
      /UNIQUE constraint failed/i,
    )
  })
})
