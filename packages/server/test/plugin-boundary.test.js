import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTaskService } from '../plugins/task-service.js'
import { createPluginStore, STORE_QUOTA_BYTES } from '../plugins/store.js'
import { PluginSupervisor } from '../plugins/supervisor.js'
import { minimalEnvironment } from '../team/process.js'
import { openPluginDatabase } from '@trellis-board/test-support/plugin-runtime.js'

function makeRepo(name, tasks = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `trellis-boundary-${name}-`))
  for (const [relativeDir, task] of Object.entries(tasks)) {
    const dir = path.join(root, '.trellis', 'tasks', relativeDir)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify(task, null, 2))
  }
  return root
}

function makeDb() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-boundary-db-'))
  return {
    db: openPluginDatabase({ root }),
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true })
    },
  }
}

test('插件子进程环境只保留白名单键，不外泄宿主凭据', () => {
  const saved = process.env.TRELLIS_LOCAL_PLUGIN_SECRET
  process.env.TRELLIS_LOCAL_PLUGIN_SECRET = 'super-secret'
  try {
    const env = minimalEnvironment()
    assert.equal(env.TRELLIS_LOCAL_PLUGIN_SECRET, undefined)
    assert.equal(env.TRELLIS_LOCAL_PLUGIN_TOKEN, undefined)
    assert.ok(Object.keys(env).every((key) => !/TOKEN|SECRET|PASSWORD/i.test(key)))
  } finally {
    if (saved === undefined) delete process.env.TRELLIS_LOCAL_PLUGIN_SECRET
    else process.env.TRELLIS_LOCAL_PLUGIN_SECRET = saved
  }
})

test('plugin store 超过键数配额时报 STORE_QUOTA_EXCEEDED', () => {
  const fixture = makeDb()
  try {
    const store = createPluginStore({ db: fixture.db, quotaKeys: 2 })
    store.setState('p', 'a', 1)
    store.setState('p', 'b', 2)
    store.setState('p', 'a', 3)
    assert.throws(
      () => store.setState('p', 'c', 3),
      (error) => error.code === 1011 && /键数超过配额/.test(error.message),
    )
  } finally {
    fixture.db.close()
    fixture.cleanup()
  }
})

test('plugin store 超过容量配额时报错且不破坏已有数据', () => {
  const fixture = makeDb()
  try {
    const store = createPluginStore({ db: fixture.db, quotaBytes: 40 })
    store.setState('p', 'a', 'x'.repeat(10))
    assert.throws(
      () => store.setState('p', 'b', 'y'.repeat(80)),
      (error) => error.code === 1011 && /容量超过配额/.test(error.message),
    )
    assert.equal(store.getState('p', 'a'), 'x'.repeat(10))
    assert.ok(STORE_QUOTA_BYTES > 0)
  } finally {
    fixture.db.close()
    fixture.cleanup()
  }
})

test('tasks.list 不传 repositoryId 必须显式 scope:all，否则报参数错误', () => {
  const repoA = makeRepo('a', { '12-01-alpha': { title: 'Alpha', status: 'planning' } })
  const repoB = makeRepo('b', { '12-01-beta': { title: 'Beta', status: 'planning' } })
  const fixture = makeDb()
  try {
    const service = createTaskService({
      repositories: [
        { id: 'a', name: 'a', path: repoA },
        { id: 'b', name: 'b', path: repoB },
      ],
      db: fixture.db,
    })
    assert.throws(
      () => service.list({}),
      (error) => /repositoryId/.test(error.message) && /scope/.test(error.message),
    )
    const scoped = service.list({ repositoryId: 'a' })
    assert.deepEqual(
      scoped.map((task) => task.title),
      ['Alpha'],
    )
    const all = service.list({ scope: 'all' })
    assert.deepEqual(all.map((task) => task.title).sort(), ['Alpha', 'Beta'])
  } finally {
    fixture.db.close()
    fixture.cleanup()
    fs.rmSync(repoA, { recursive: true, force: true })
    fs.rmSync(repoB, { recursive: true, force: true })
  }
})

test('tasks.updateMeta 拒绝未声明的 meta 键，external 需要 namespace/ref', () => {
  const repo = makeRepo('meta', {
    '12-01-gamma': { title: 'Gamma', status: 'planning', meta: { witops: { type: 4 } } },
  })
  const fixture = makeDb()
  try {
    const service = createTaskService({ repositories: [{ id: 'r', path: repo }], db: fixture.db })
    assert.throws(
      () => service.updateMeta({ repositoryId: 'r', relativeDir: '12-01-gamma', meta: { foo: 1 } }),
      (error) => error.code === 1004 && /meta\.foo/.test(error.message),
    )
    assert.throws(
      () =>
        service.updateMeta({
          repositoryId: 'r',
          relativeDir: '12-01-gamma',
          meta: { external: [{ ref: 'x:1' }] },
        }),
      (error) => /namespace/.test(error.message),
    )
    const updated = service.updateMeta({
      repositoryId: 'r',
      relativeDir: '12-01-gamma',
      meta: { external: [{ namespace: 'witops@prod', ref: 'workitem:T1' }] },
    })
    assert.deepEqual(updated.meta.external, [{ namespace: 'witops@prod', ref: 'workitem:T1' }])
    assert.deepEqual(updated.meta.witops, { type: 4 })
  } finally {
    fixture.db.close()
    fixture.cleanup()
    fs.rmSync(repo, { recursive: true, force: true })
  }
})

test('tasks.updateMeta 支持 meta.witops: null 显式删除，对象路径仍受冲突保护', () => {
  const repo = makeRepo('meta-null', {
    '12-01-delta': {
      title: 'Delta',
      status: 'planning',
      meta: {
        witops: { type: 4, businessId: '10001' },
        external: [{ namespace: 'witops@prod', ref: 'workitem:10001' }],
      },
    },
  })
  const fixture = makeDb()
  try {
    const service = createTaskService({ repositories: [{ id: 'r', path: repo }], db: fixture.db })
    const updated = service.updateMeta({
      repositoryId: 'r',
      relativeDir: '12-01-delta',
      meta: { witops: null, external: [] },
    })
    assert.equal(updated.meta.witops, undefined)
    assert.deepEqual(updated.meta.external, [])

    service.updateMeta({
      repositoryId: 'r',
      relativeDir: '12-01-delta',
      meta: { witops: { type: 4, businessId: '10001' } },
    })
    assert.throws(
      () =>
        service.updateMeta({
          repositoryId: 'r',
          relativeDir: '12-01-delta',
          meta: { witops: { businessId: '20002' } },
        }),
      (error) => error.code === 1004 && /businessId/.test(error.message),
    )
  } finally {
    fixture.db.close()
    fixture.cleanup()
    fs.rmSync(repo, { recursive: true, force: true })
  }
})

test('task/list 的 scope:all 需要 tasks:read:all，否则拒绝并写审计', async () => {
  const supervisor = Object.create(PluginSupervisor.prototype)
  const audits = []
  supervisor.audit = (state, kind, detail) => audits.push({ kind, detail })
  supervisor.tasks = { list: (params) => ({ params }) }
  const state = { id: 'plugin-x', manifest: { permissions: ['tasks:read'] } }

  await assert.rejects(
    supervisor.handlePluginRequest(state, { method: 'task/list', params: { scope: 'all' } }),
    (error) => error.code === 1001 && /tasks:read:all/.test(error.message),
  )
  assert.equal(audits.at(-1)?.kind, 'permission_denied')

  state.manifest.permissions.push('tasks:read:all')
  const result = await supervisor.handlePluginRequest(state, {
    method: 'task/list',
    params: { scope: 'all' },
  })
  assert.equal(result.params.scope, 'all')
  assert.equal(audits.at(-1)?.kind, 'task_list_all')
})

function collectPluginJsFiles(dir) {
  const files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === 'test' || entry.name === 'node_modules') continue
      files.push(...collectPluginJsFiles(path.join(dir, entry.name)))
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      files.push(path.join(dir, entry.name))
    }
  }
  return files
}

test('调用 scope:all 的插件都在 manifest 里声明 tasks:read:all', () => {
  const pluginsRoot = path.join(process.cwd(), 'plugins')
  const checkedPlugins = new Set()
  const scopeAllPattern = /\bscope\s*:\s*['"]all['"]|\.scope\s*=\s*['"]all['"]/

  for (const entry of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const pluginDir = path.join(pluginsRoot, entry.name)
    const manifestPath = path.join(pluginDir, 'plugin.json')
    if (!fs.existsSync(manifestPath)) continue

    const jsFiles = collectPluginJsFiles(pluginDir)
    const usesScopeAll = jsFiles.some((file) => scopeAllPattern.test(fs.readFileSync(file, 'utf8')))
    if (!usesScopeAll) continue

    checkedPlugins.add(entry.name)
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    assert.ok(
      Array.isArray(manifest.permissions) && manifest.permissions.includes('tasks:read:all'),
      `plugins/${entry.name} 缺少 tasks:read:all`,
    )
  }

  assert.ok(checkedPlugins.size > 0, '至少应扫描到一个使用 scope:all 的插件')
})
