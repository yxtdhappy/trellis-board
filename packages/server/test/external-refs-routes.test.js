import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createUser } from '../team/auth.js'
import { createTeamRuntime } from '../team/http.js'

const PUBLIC_ORIGIN = 'http://127.0.0.1:4321'
const HOST = '127.0.0.1:4321'
const LOGGER = { info() {}, warn() {}, error() {} }

function request(runtime, pathname, { method = 'GET', body = null, cookie = null } = {}) {
  const address = runtime.address()
  const payload = body == null ? null : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const headers = { host: HOST }
    if (payload != null) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = Buffer.byteLength(payload)
    }
    if (method !== 'GET') headers.origin = PUBLIC_ORIGIN
    if (cookie) headers.cookie = cookie
    const req = http.request(
      { hostname: '127.0.0.1', port: address.port, path: pathname, method, headers },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let parsed = null
          try {
            parsed = text ? JSON.parse(text) : null
          } catch {
            parsed = text
          }
          resolve({ status: response.statusCode, headers: response.headers, body: parsed })
        })
      },
    )
    req.on('error', reject)
    if (payload != null) req.write(payload)
    req.end()
  })
}

function cookieOf(response) {
  return String((response.headers['set-cookie'] || [])[0] || '').split(';')[0]
}

async function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-extref-'))
  const dataDir = path.join(root, 'data')
  const runtime = await createTeamRuntime({
    config: {
      mode: 'team',
      bindHost: '127.0.0.1',
      port: 0,
      publicUrl: new URL(PUBLIC_ORIGIN),
      publicOrigin: PUBLIC_ORIGIN,
      sessionTtlMs: 12 * 60 * 60 * 1000,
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
  const db = runtime.db
  db.prepare(
    "INSERT INTO team(id, name, slug, status, created_at, updated_at) VALUES ('team-1','团队一','team-1','active',?,?)",
  ).run(now, now)
  db.prepare(`
    INSERT INTO repositories(id, name, path, path_key, position, created_at, updated_at)
    VALUES ('project-1', '项目一', '/tmp/project-1', '/tmp/project-1', 0, ?, ?)
  `).run(now, now)
  db.prepare(`
    INSERT INTO team_project(
      repository_id, team_id, workspace_key, remote_url, remote_identity_hash,
      sync_branch, trusted_task_toolchain_sha256, sync_status, created_at, updated_at
    ) VALUES ('project-1', 'team-1', 'project-1', 'https://example.com/p.git', 'hash',
      'main', ?, 'current', ?, ?)
  `).run('a'.repeat(64), now, now)
  for (const [username, role] of [
    ['lead', 'lead'],
    ['viewer', 'read_only'],
  ]) {
    await createUser(db, {
      username,
      displayName: username,
      password: `${username}-Password-123`,
      systemAdmin: false,
      mustChangePassword: false,
    })
    db.prepare(`
      INSERT INTO team_member(team_id, user_id, role, created_at, updated_at)
      SELECT 'team-1', id, 'member', ?, ? FROM user_account WHERE username = ?
    `).run(now, now, username)
    db.prepare(`
      INSERT INTO project_member(project_id, user_id, role, trellis_dev_id, created_at, updated_at)
      SELECT 'project-1', id, ?, ?, ?, ? FROM user_account WHERE username = ?
    `).run(role, role === 'read_only' ? null : username, now, now, username)
  }
  async function login(username) {
    const response = await request(runtime, '/api/auth/login', {
      method: 'POST',
      body: { username, password: `${username}-Password-123` },
    })
    assert.equal(response.status, 200)
    return cookieOf(response)
  }
  const cleanup = async () => {
    await runtime.stop()
    fs.rmSync(root, { recursive: true, force: true })
  }
  return { runtime, session: await login('lead'), viewer: await login('viewer'), cleanup }
}

test('外部关联：认领、查询、幂等与冲突', async (t) => {
  const { runtime, session, cleanup } = await setup()
  t.after(cleanup)

  const claim = await request(runtime, '/api/external-refs/claim', {
    method: 'POST',
    cookie: session,
    body: {
      namespace: 'witops@prod',
      ref: 'workitem:T1',
      projectId: 'project-1',
      taskSpaceId: 'space-1',
      taskUid: 'task-a',
      taskKey: 'R35872-quick',
      payload: { code: 'T1', title: '首个任务' },
    },
  })
  assert.equal(claim.status, 201)
  assert.equal(claim.body.created, true)
  assert.equal(claim.body.link.state, 'active')
  assert.equal(claim.body.link.taskUid, 'task-a')
  assert.deepEqual(claim.body.link.payload, { code: 'T1', title: '首个任务' })

  const again = await request(runtime, '/api/external-refs/claim', {
    method: 'POST',
    cookie: session,
    body: {
      namespace: 'witops@prod',
      ref: 'workitem:T1',
      projectId: 'project-1',
      taskUid: 'task-a',
      payload: { code: 'T1', title: '改名后' },
    },
  })
  assert.equal(again.status, 200)
  assert.equal(again.body.created, false)
  assert.equal(again.body.link.payload.title, '改名后')

  const found = await request(
    runtime,
    '/api/external-refs/find?namespace=witops%40prod&ref=workitem%3AT1&projectId=project-1',
    { cookie: session },
  )
  assert.equal(found.status, 200)
  assert.equal(found.body.link.taskUid, 'task-a')

  const conflict = await request(runtime, '/api/external-refs/claim', {
    method: 'POST',
    cookie: session,
    body: {
      namespace: 'witops@prod',
      ref: 'workitem:T1',
      projectId: 'project-1',
      taskUid: 'task-b',
    },
  })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.body.code, 'EXTERNAL_REF_CONFLICT')
  assert.equal(conflict.body.details.holder.taskUid, 'task-a')

  const listed = await request(runtime, '/api/external-refs?projectId=project-1', {
    cookie: session,
  })
  assert.equal(listed.status, 200)
  assert.equal(listed.body.total, 1)

  const byTask = await request(runtime, '/api/external-refs/task/task-a?projectId=project-1', {
    cookie: session,
  })
  assert.equal(byTask.status, 200)
  assert.equal(byTask.body.items[0].ref, 'workitem:T1')

  const audits = runtime.db
    .prepare("SELECT action FROM audit_event WHERE target_type = 'external_ref' ORDER BY id")
    .all()
    .map((row) => row.action)
  assert.ok(audits.includes('external_ref.claim'))
})

test('外部关联：预占释放、解绑与改指', async (t) => {
  const { runtime, session, cleanup } = await setup()
  t.after(cleanup)

  const reserved = await request(runtime, '/api/external-refs/claim', {
    method: 'POST',
    cookie: session,
    body: {
      namespace: 'witops@prod',
      ref: 'workitem:T2',
      projectId: 'project-1',
      taskUid: 'task-a',
      ttlSeconds: 60,
    },
  })
  assert.equal(reserved.status, 201)
  assert.equal(reserved.body.link.state, 'reserved')
  assert.ok(reserved.body.link.reservationExpiresAt)

  const released = await request(runtime, '/api/external-refs/release', {
    method: 'POST',
    cookie: session,
    body: { reservationId: reserved.body.link.reservationId },
  })
  assert.equal(released.status, 200)
  assert.equal(released.body.released, true)

  const gone = await request(
    runtime,
    '/api/external-refs/find?namespace=witops%40prod&ref=workitem%3AT2&projectId=project-1',
    { cookie: session },
  )
  assert.equal(gone.body.link, null)

  const active = await request(runtime, '/api/external-refs/claim', {
    method: 'POST',
    cookie: session,
    body: {
      namespace: 'witops@prod',
      ref: 'workitem:T3',
      projectId: 'project-1',
      taskUid: 'task-a',
    },
  })
  assert.equal(active.status, 201)

  const repointed = await request(runtime, '/api/external-refs/repoint', {
    method: 'POST',
    cookie: session,
    body: { id: active.body.link.id, taskUid: 'task-b', taskKey: 'other-task' },
  })
  assert.equal(repointed.status, 200)
  assert.equal(repointed.body.link.taskUid, 'task-b')

  const unbound = await request(runtime, '/api/external-refs/unbind', {
    method: 'POST',
    cookie: session,
    body: { id: active.body.link.id },
  })
  assert.equal(unbound.status, 200)
  assert.equal(unbound.body.unbound, true)
  assert.equal(unbound.body.link.state, 'revoked')
})

test('外部关联：只读成员不能写入', async (t) => {
  const { runtime, viewer, cleanup } = await setup()
  t.after(cleanup)

  const denied = await request(runtime, '/api/external-refs/claim', {
    method: 'POST',
    cookie: viewer,
    body: {
      namespace: 'witops@prod',
      ref: 'workitem:T9',
      projectId: 'project-1',
      taskUid: 'task-x',
    },
  })
  assert.equal(denied.status, 403)
  assert.equal(denied.body.code, 'FORBIDDEN')

  const visible = await request(runtime, '/api/external-refs?projectId=project-1', {
    cookie: viewer,
  })
  assert.equal(visible.status, 200)
})

test('外部关联：参数校验', async (t) => {
  const { runtime, session, cleanup } = await setup()
  t.after(cleanup)

  const missingNamespace = await request(runtime, '/api/external-refs/claim', {
    method: 'POST',
    cookie: session,
    body: { ref: 'workitem:T1', projectId: 'project-1', taskUid: 'task-a' },
  })
  assert.equal(missingNamespace.status, 400)

  const badState = await request(runtime, '/api/external-refs?projectId=project-1&state=bogus', {
    cookie: session,
  })
  assert.equal(badState.status, 400)

  const missingProject = await request(runtime, '/api/external-refs', { cookie: session })
  assert.equal(missingProject.status, 400)

  const unknown = await request(runtime, '/api/external-refs/nope', { cookie: session })
  assert.equal(unknown.status, 404)
})

test('外部关联：冲突清单、裁决与 sweep 路由可达', async (t) => {
  const { runtime, session, cleanup } = await setup()
  t.after(cleanup)

  const now = new Date().toISOString()
  const insertConflict = (id, taskUid) =>
    runtime.db
      .prepare(`
        INSERT INTO task_external_ref(
          id, task_uid, project_id, task_space_id, namespace, ref, state,
          payload_json, legacy, archived, created_at, updated_at
        ) VALUES (?, ?, 'project-1', 'space-1', 'witops@prod', 'workitem:T77', 'conflict', '{}', 0, 0, ?, ?)
      `)
      .run(id, taskUid, now, now)
  insertConflict('conflict-a', 'task-a')
  insertConflict('conflict-b', 'task-b')
  runtime.db
    .prepare(`
      INSERT INTO task_external_ref(
        id, task_uid, project_id, task_space_id, namespace, ref, state,
        payload_json, legacy, archived, created_at, updated_at, reservation_expires_at
      ) VALUES ('stale-reserved', 'task-c', 'project-1', 'space-1', 'witops@prod', 'workitem:T78', 'reserved',
        '{}', 0, 0, ?, ?, '2000-01-01T00:00:00.000Z')
    `)
    .run(now, now)

  const conflicts = await request(runtime, '/api/external-refs/conflicts?projectId=project-1', {
    cookie: session,
  })
  assert.equal(conflicts.status, 200)
  assert.equal(conflicts.body.total, 2)

  const resolved = await request(runtime, '/api/external-refs/resolve', {
    method: 'POST',
    cookie: session,
    body: { id: 'conflict-a', action: 'keep' },
  })
  assert.equal(resolved.status, 200)
  assert.equal(resolved.body.link.state, 'active')
  assert.equal(resolved.body.revoked, 1)

  const swept = await request(runtime, '/api/external-refs/sweep', {
    method: 'POST',
    cookie: session,
    body: { projectId: 'project-1' },
  })
  assert.equal(swept.status, 200)
  assert.equal(swept.body.expired, 1)
})
