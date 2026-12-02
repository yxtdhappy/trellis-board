import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { PluginSupervisor } from '../plugins/supervisor.js'
import { validateManifest } from '../plugins/version.js'
import { PERMISSION_BY_METHOD, PLUGIN_TO_HOST_TIMEOUTS } from '../plugins/protocol.js'
import { makeWorkspace, openPluginDatabase } from '@trellis-board/test-support/plugin-runtime.js'

function makeDb() {
  // 必须走 makeWorkspace：它提供临时 databaseFile，避免落到本机真实数据库。
  const workspace = makeWorkspace()
  return {
    db: openPluginDatabase(workspace),
    cleanup() {
      fs.rmSync(workspace.root, { recursive: true, force: true })
    },
  }
}

function makeSupervisor(db) {
  const supervisor = Object.create(PluginSupervisor.prototype)
  supervisor.db = db
  const audits = []
  supervisor.audit = (state, kind, detail) => audits.push({ kind, detail })
  supervisor.requireActor = () => ({})
  return { supervisor, audits }
}

function makeState(overrides = {}) {
  return {
    id: 'witops-core',
    manifest: {
      permissions: ['external:read', 'external:write'],
      externalNamespaces: ['witops@prod'],
      ...overrides,
    },
  }
}

test('external 相关方法在协议表里声明了权限与超时', () => {
  assert.equal(PERMISSION_BY_METHOD['external/claim'], 'external:write')
  assert.equal(PERMISSION_BY_METHOD['external/find'], 'external:read')
  assert.equal(PLUGIN_TO_HOST_TIMEOUTS['external/claim'], 10_000)
})

test('manifest 的 externalNamespaces 必须合法且配套 external:read', () => {
  const base = { id: 'p', name: 'P', version: '1.0.0', apiVersion: 1 }
  const ok = validateManifest(
    { ...base, permissions: ['external:read'], externalNamespaces: ['witops@prod'] },
    { hostApiVersion: 1 },
  )
  assert.equal(ok.ok, true)

  const badPattern = validateManifest(
    { ...base, permissions: ['external:read'], externalNamespaces: ['WitOps Prod'] },
    { hostApiVersion: 1 },
  )
  assert.equal(badPattern.ok, false)

  const missingPermission = validateManifest(
    { ...base, permissions: [], externalNamespaces: ['witops@prod'] },
    { hostApiVersion: 1 },
  )
  assert.equal(missingPermission.ok, false)

  const duplicated = validateManifest(
    { ...base, permissions: ['external:read'], externalNamespaces: ['a', 'a'] },
    { hostApiVersion: 1 },
  )
  assert.equal(duplicated.ok, false)
})

test('插件只能操作自己声明的命名空间', async () => {
  const fixture = makeDb()
  try {
    const { supervisor, audits } = makeSupervisor(fixture.db)
    const state = makeState()
    await assert.rejects(
      () =>
        supervisor.handlePluginRequest(state, {
          method: 'external/claim',
          params: { namespace: 'other@prod', ref: 'workitem:T1', projectId: 'p', taskUid: 't1' },
        }),
      (error) => error.code === 1001 && /命名空间/.test(error.message),
    )
    assert.ok(audits.some((item) => item.kind === 'permission_denied'))
  } finally {
    fixture.db.close()
    fixture.cleanup()
  }
})

test('插件认领外部内容后 owner_plugin_id 记录来源，冲突映射为 1014', async () => {
  const fixture = makeDb()
  try {
    const { supervisor } = makeSupervisor(fixture.db)
    const state = makeState()
    const claimed = await supervisor.handlePluginRequest(state, {
      method: 'external/claim',
      params: {
        namespace: 'witops@prod',
        ref: 'workitem:T1',
        projectId: 'project-1',
        taskSpaceId: 'space-1',
        taskUid: 'task-a',
        payload: { code: 'T1' },
      },
    })
    assert.equal(claimed.created, true)
    assert.equal(claimed.link.ownerPluginId, 'witops-core')

    const found = await supervisor.handlePluginRequest(state, {
      method: 'external/find',
      params: { namespace: 'witops@prod', ref: 'workitem:T1' },
    })
    assert.equal(found.link.taskUid, 'task-a')

    await assert.rejects(
      () =>
        supervisor.handlePluginRequest(state, {
          method: 'external/claim',
          params: {
            namespace: 'witops@prod',
            ref: 'workitem:T1',
            projectId: 'project-1',
            taskUid: 'task-b',
          },
        }),
      (error) => error.code === 1014,
    )

    const list = await supervisor.handlePluginRequest(state, {
      method: 'external/list',
      params: { namespace: 'witops@prod', projectId: 'project-1' },
    })
    assert.equal(list.total, 1)

    const unbound = await supervisor.handlePluginRequest(state, {
      method: 'external/unbind',
      params: { id: claimed.link.id },
    })
    assert.equal(unbound.unbound, true)
  } finally {
    fixture.db.close()
    fixture.cleanup()
  }
})
