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
} from '../team/external-refs/reservations.js'
import { reconcileExternalRefs } from '../../../scripts/extref-reconcile.mjs'

const LOGGER = { info() {}, warn() {}, error() {} }

async function withRuntime(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-extref-e2e-'))
  const dataDir = path.join(root, 'data')
  const runtime = await createTeamRuntime({
    config: {
      mode: 'team',
      bindHost: '127.0.0.1',
      port: 0,
      publicUrl: new URL('http://127.0.0.1:4323'),
      publicOrigin: 'http://127.0.0.1:4323',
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
  try {
    await fn(runtime)
  } finally {
    await runtime.stop()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

const taskJson = (uid, ref) =>
  JSON.stringify({
    uid,
    id: uid,
    meta: { external: [{ namespace: 'witops@prod', ref, payload: { code: ref.split(':')[1] } }] },
  })

test('两台客户端同时导入同一 WitOps 任务：先到者 active，后到者 conflict，裁决后只剩一条', async () => {
  await withRuntime(async ({ db }) => {
    const at = new Date().toISOString()
    const first = deriveTaskExternalRefs(db, {
      taskUid: 'uid-a',
      projectId: 'project-1',
      taskSpaceId: 'space-1',
      taskKey: 'project-1::11-28-quick',
      contentText: taskJson('uid-a', 'workitem:173768'),
      timestamp: at,
    })
    assert.equal(first.changed, 1)

    const second = deriveTaskExternalRefs(db, {
      taskUid: 'uid-b',
      projectId: 'project-1',
      taskSpaceId: 'space-1',
      taskKey: 'project-1::11-28-quick-copy',
      contentText: taskJson('uid-b', 'workitem:173768'),
      timestamp: at,
    })
    assert.equal(second.conflicts, 2)

    const conflicts = listExternalRefConflicts(db, { projectId: 'project-1' })
    assert.equal(conflicts.length, 2)
    assert.equal(findExternalRef(db, { namespace: 'witops@prod', ref: 'workitem:173768' }), null)

    const winner = conflicts.find((item) => item.taskUid === 'uid-a')
    resolveExternalRefConflict(db, { id: winner.id, action: 'keep' })
    const live = findExternalRef(db, { namespace: 'witops@prod', ref: 'workitem:173768' })
    assert.equal(live.taskUid, 'uid-a')
    assert.equal(listExternalRefConflicts(db, { projectId: 'project-1' }).length, 0)
  })
})

test('reconcileExternalRefs 输出可读的对账结果', async () => {
  await withRuntime(async ({ db }) => {
    claimExternalRef(db, {
      namespace: 'witops@prod',
      ref: 'workitem:173768',
      projectId: 'project-1',
      taskUid: 'uid-a',
    })
    db.prepare(`
      INSERT INTO task_external_ref(
        id, task_uid, project_id, task_space_id, namespace, ref, state,
        payload_json, legacy, archived, created_at, updated_at
      ) VALUES ('legacy-1','legacy:12-01-old','project-1','space-1','witops@prod','workitem:9','active','{}',1,0,?,?)
    `).run(new Date().toISOString(), new Date().toISOString())

    const report = reconcileExternalRefs(db, { projectId: 'project-1' })
    assert.equal(report.total, 2)
    assert.equal(report.byState.active, 2)
    assert.equal(report.legacy, 1)
    assert.equal(report.conflicts, 0)
    assert.equal(report.namespaces['witops@prod'], 2)
    assert.match(report.summary, /active=2/)
  })
})
