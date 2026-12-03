import test from 'node:test'
import assert from 'node:assert/strict'
import { createManualLink, ManualLinkError } from '../server/services/manual-link.js'

function makeLink({ updateMeta } = {}) {
  const claims = []
  const ctx = {
    tasks: {
      async get() {
        return {
          taskKey: 'repo::12-03-active',
          uid: 'uid-active',
          title: '活跃任务',
          status: 'planning',
          meta: {},
        }
      },
      updateMeta: updateMeta ?? (async () => ({})),
    },
  }
  const provider = {
    namespace: 'witops@prod',
    async find() {
      return null
    },
    async list() {
      return { items: [] }
    },
    async claim(params) {
      claims.push(params)
      return { created: true, link: { id: 'ref-1' } }
    },
    async unbind() {
      return { unbound: true }
    },
  }
  const link = createManualLink({
    ctx,
    config: {},
    links: { invalidate() {} },
    provider,
    fetchItem: async (type, id) => ({
      type,
      id,
      title: '列表页重构',
      code: 'T10001',
      status: '进行中',
      typeName: '任务',
    }),
    clearReadCache() {},
    logger: { warn() {} },
  })
  return { link, claims }
}

test('手动关联：task.json 镜像失败时保留 DB 关联并返回 db-only', async () => {
  const { link, claims } = makeLink({
    updateMeta: async () => {
      throw new Error('EACCES: permission denied')
    },
  })
  const result = await link.link({ type: 4, id: '10001', taskKey: 'repo::12-03-active' })
  assert.equal(result.syncStatus, 'db-only')
  assert.match(result.mirrorError, /EACCES/)
  assert.equal(claims.length, 1)
  assert.equal(claims[0].taskUid, 'uid-active')
})

test('手动关联：需求使用 requirement: 前缀，归档任务跳过文件镜像', async () => {
  const { link, claims } = makeLink()
  const active = await link.link({ type: 3, id: '3001', taskKey: 'repo::12-03-active' })
  assert.equal(active.syncStatus, 'mirrored')
  assert.equal(claims[0].type, 3)
  assert.equal(claims[0].businessId, '3001')
  assert.equal(claims[0].archived, false)

  const ctx = {
    tasks: {
      async get() {
        throw new Error('任务不存在')
      },
      async search() {
        return {
          items: [
            {
              taskKey: 'repo::archive/2026-09/12-03-old',
              taskUid: 'uid-old',
              title: '归档任务',
              status: 'done',
              archived: true,
            },
          ],
        }
      },
      async updateMeta() {
        throw new Error('归档任务不应写文件')
      },
    },
  }
  const provider = {
    namespace: 'witops@prod',
    async find() {
      return null
    },
    async list() {
      return { items: [] }
    },
    async claim() {
      return { created: true, link: { id: 'ref-2' } }
    },
  }
  const archivedLink = createManualLink({
    ctx,
    config: {},
    links: { invalidate() {} },
    provider,
    fetchItem: async (type, id) => ({ type, id, title: '归档任务', code: 'T1' }),
    clearReadCache() {},
    logger: { warn() {} },
  })
  const result = await archivedLink.link({
    type: 4,
    id: '10001',
    taskKey: 'repo::archive/2026-09/12-03-old',
  })
  assert.equal(result.syncStatus, 'db-only')
  assert.equal(result.link.archived, true)
})

test('手动关联：缺少 taskKey / 未知类型返回 ManualLinkError', async () => {
  const { link } = makeLink()
  await assert.rejects(
    () => link.link({ type: 4, id: '10001' }),
    (error) => error instanceof ManualLinkError && error.code === 'INVALID_TASK_KEY',
  )
  await assert.rejects(
    () => link.link({ type: 9, id: '10001', taskKey: 'repo::12-03-active' }),
    (error) => error instanceof ManualLinkError && error.code === 'INVALID_TYPE',
  )
})

test('手动关联：同一 taskUid 的不同 taskKey 前缀视为同一任务', async () => {
  const claims = []
  const link = createManualLink({
    ctx: {
      tasks: {
        async get() {
          return {
            taskKey: 'repo::12-03-active',
            uid: 'uid-active',
            title: '活跃任务',
            status: 'planning',
            meta: {},
          }
        },
        async updateMeta() {
          return {}
        },
      },
    },
    config: {},
    links: { invalidate() {} },
    provider: {
      namespace: 'witops@prod',
      async find() {
        return { taskUid: 'uid-active', taskKey: 'uuid::12-03-active', ref: 'workitem:10001' }
      },
      async list() {
        return { items: [] }
      },
      async claim(params) {
        claims.push(params)
        return { created: true, link: { id: 'ref-1' } }
      },
    },
    fetchItem: async (type, id) => ({ type, id, title: '列表页重构', code: 'T10001' }),
    clearReadCache() {},
    logger: { warn() {} },
  })
  const result = await link.link({ type: 4, id: '10001', taskKey: 'repo::12-03-active' })
  assert.equal(result.syncStatus, 'mirrored')
  assert.equal(claims.length, 1)
})

test('手动关联：任务被同一 taskUid 的另一条 DB 行占用时拒绝', async () => {
  const link = createManualLink({
    ctx: {
      tasks: {
        async get() {
          return {
            taskKey: 'repo::12-03-active',
            uid: 'uid-active',
            title: '活跃任务',
            status: 'planning',
            meta: {},
          }
        },
        async updateMeta() {
          return {}
        },
      },
    },
    config: {},
    links: { invalidate() {} },
    provider: {
      namespace: 'witops@prod',
      async find() {
        return null
      },
      async list() {
        return {
          items: [
            {
              taskUid: 'uid-active',
              taskKey: 'uuid::12-03-active',
              ref: 'workitem:99999',
              state: 'active',
            },
          ],
        }
      },
      async claim() {
        throw new Error('不应认领')
      },
    },
    fetchItem: async (type, id) => ({ type, id, title: '列表页重构', code: 'T10001' }),
    clearReadCache() {},
    logger: { warn() {} },
  })
  await assert.rejects(
    () => link.link({ type: 4, id: '10001', taskKey: 'repo::12-03-active' }),
    (error) => error instanceof ManualLinkError && error.code === 'TRELLIS_TASK_OCCUPIED',
  )
})

test('任务列表：按 taskUid 标记占用，不受 taskKey 前缀差异影响', async () => {
  const link = createManualLink({
    ctx: {
      tasks: {
        async search() {
          return {
            items: [
              {
                taskUid: 'uid-active',
                taskKey: 'repo::12-03-active',
                title: '活跃任务',
                status: 'planning',
                relativeDir: '12-03-active',
              },
            ],
          }
        },
      },
    },
    config: { repositoryId: 'repo' },
    links: { invalidate() {} },
    provider: {
      namespace: 'witops@prod',
      async list() {
        return {
          items: [
            {
              taskUid: 'uid-active',
              taskKey: 'uuid::12-03-active',
              ref: 'workitem:10001',
              payload: { code: 'T10001' },
            },
          ],
        }
      },
    },
    fetchItem: async () => null,
    clearReadCache() {},
    logger: { warn() {} },
  })
  const result = await link.listTasks({ repositoryId: 'repo' })
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].witops.code, 'T10001')
})
