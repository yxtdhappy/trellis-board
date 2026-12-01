import test from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from '../database.js'
import {
  deriveTaskExternalRefs,
  externalEntriesOf,
  revokeTaskExternalRefs,
  taskUidOf,
} from '../team/external-refs/derive.js'

function withDb(fn) {
  const db = openDatabase({ databaseFile: ':memory:' })
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

function taskJson({ uid, external, id = 'task-a' }) {
  const task = { id, title: 'Task', status: 'planning' }
  if (uid) task.uid = uid
  if (external !== undefined) task.meta = { external }
  return JSON.stringify(task)
}

const BASE = {
  projectId: 'proj-1',
  taskSpaceId: 'space-1',
  taskKey: 'proj-1::12-01-a',
  timestamp: '2026-12-01T00:00:00.000Z',
}

function rows(db) {
  return db.prepare('SELECT * FROM task_external_ref ORDER BY created_at, id').all()
}

test('v21 建表且 live 状态唯一索引生效', () => {
  withDb((db) => {
    const insert = db.prepare(`
      INSERT INTO task_external_ref(id, task_uid, project_id, task_space_id, namespace, ref, state,
        payload_json, created_at, updated_at)
      VALUES (?, ?, 'p', 's', 'witops@prod', 'workitem:T1', ?, '{}', 'now', 'now')
    `)
    insert.run('a', 'uid-a', 'active')
    assert.throws(() => insert.run('b', 'uid-b', 'active'), /UNIQUE|constraint/i)
    insert.run('c', 'uid-b', 'revoked')
    assert.equal(rows(db).length, 2)
  })
})

test('派生写入 active，重复派生幂等', () => {
  withDb((db) => {
    const contentText = taskJson({
      uid: '01930c1e-0000-7000-8000-000000000001',
      external: [{ namespace: 'witops@prod', ref: 'workitem:T173768', payload: { code: 'T173768' } }],
    })
    const first = deriveTaskExternalRefs(db, { ...BASE, taskUid: null, contentText })
    assert.deepEqual(first, { changed: 1, conflicts: 0, revoked: 0 })
    const second = deriveTaskExternalRefs(db, { ...BASE, taskUid: null, contentText })
    assert.deepEqual(second, { changed: 1, conflicts: 0, revoked: 0 })
    const all = rows(db)
    assert.equal(all.length, 1)
    assert.equal(all[0].state, 'active')
    assert.equal(JSON.parse(all[0].payload_json).code, 'T173768')
  })
})

test('文件没有 meta.external 时不动数据库', () => {
  withDb((db) => {
    const contentText = taskJson({ uid: 'uid-x' })
    const result = deriveTaskExternalRefs(db, { ...BASE, contentText })
    assert.deepEqual(result, { changed: 0, conflicts: 0, revoked: 0 })
    assert.equal(rows(db).length, 0)
  })
})

test('文件删除某条关联后派生为 revoked', () => {
  withDb((db) => {
    const uid = '01930c1e-0000-7000-8000-000000000002'
    deriveTaskExternalRefs(db, {
      ...BASE,
      contentText: taskJson({
        uid,
        external: [{ namespace: 'witops@prod', ref: 'workitem:T1' }],
      }),
    })
    assert.equal(rows(db).length, 1)
    // 同一任务同一 namespace 只能有一条 live 关联：换成另一个 ref 时旧行撤销。
    const result = deriveTaskExternalRefs(db, {
      ...BASE,
      contentText: taskJson({ uid, external: [{ namespace: 'witops@prod', ref: 'story:R1' }] }),
    })
    assert.deepEqual(result, { changed: 1, conflicts: 0, revoked: 1 })
    const states = Object.fromEntries(rows(db).map((row) => [row.ref, row.state]))
    assert.deepEqual(states, { 'story:R1': 'active', 'workitem:T1': 'revoked' })
  })
})

test('两个任务声明同一关联时双方标 conflict', () => {
  withDb((db) => {
    deriveTaskExternalRefs(db, {
      ...BASE,
      contentText: taskJson({
        id: 'task-a',
        uid: 'uid-a',
        external: [{ namespace: 'witops@prod', ref: 'workitem:T9' }],
      }),
    })
    const result = deriveTaskExternalRefs(db, {
      ...BASE,
      taskKey: 'proj-1::12-01-b',
      contentText: taskJson({
        id: 'task-b',
        uid: 'uid-b',
        external: [{ namespace: 'witops@prod', ref: 'workitem:T9' }],
      }),
    })
    assert.equal(result.conflicts >= 1, true)
    const states = rows(db).map((row) => `${row.task_uid}:${row.state}`).sort()
    assert.deepEqual(states, ['uid-a:conflict', 'uid-b:conflict'])
  })
})

test('revokeTaskExternalRefs 撤销该任务全部活动关联', () => {
  withDb((db) => {
    const uid = 'uid-revoke'
    deriveTaskExternalRefs(db, {
      ...BASE,
      contentText: taskJson({
        uid,
        external: [{ namespace: 'witops@prod', ref: 'workitem:T1' }],
      }),
    })
    const result = revokeTaskExternalRefs(db, { taskUid: uid, timestamp: BASE.timestamp })
    assert.deepEqual(result, { revoked: 1 })
    assert.equal(rows(db)[0].state, 'revoked')
  })
})

test('缺少 uid 时回退 legacy 标记', () => {
  withDb((db) => {
    const contentText = taskJson({ id: 'legacy-one', external: [{ namespace: 'n', ref: 'r' }] })
    deriveTaskExternalRefs(db, { ...BASE, contentText })
    const row = rows(db)[0]
    assert.equal(row.task_uid, 'legacy:legacy-one')
    assert.equal(row.legacy, 1)
  })
})

test('externalEntriesOf 过滤非法项并去重', () => {
  assert.equal(externalEntriesOf({}), null)
  assert.equal(externalEntriesOf({ meta: { external: 'x' } }), null)
  assert.deepEqual(externalEntriesOf({ meta: { external: [] } }), [])
  assert.deepEqual(
    externalEntriesOf({
      meta: {
        external: [
          { namespace: 'n', ref: 'r' },
          { namespace: 'n', ref: 'r' },
          { namespace: '', ref: 'x' },
          null,
        ],
      },
    }),
    [{ namespace: 'n', ref: 'r', payload: {} }],
  )
  assert.equal(taskUidOf({ uid: 'u1' }), 'u1')
  assert.equal(taskUidOf({ id: 'abc' }), 'legacy:abc')
})
