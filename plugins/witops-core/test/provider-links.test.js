import test from 'node:test'
import assert from 'node:assert/strict'
import { createLinkIndex } from '../links.js'
import { createProvider, namespaceOf, refOf } from '../provider.js'

function fakeExternal(overrides = {}) {
  const calls = []
  const capability = {
    claim: async (params) => {
      calls.push({ method: 'claim', params })
      return {
        link: {
          id: 'l1',
          namespace: params.namespace,
          ref: params.ref,
          payload: params.payload,
          state: 'active',
          taskKey: params.taskKey,
        },
      }
    },
    find: async (params) => ({ link: { id: 'l1', namespace: params.namespace, ref: params.ref } }),
    list: async (params) => {
      calls.push({ method: 'list', params })
      return { items: overrides.items ?? [], total: (overrides.items ?? []).length }
    },
    release: async () => ({ released: true }),
    unbind: async () => ({ unbound: true }),
    repoint: async () => ({ repointed: true }),
  }
  return { capability, calls }
}

function fakeTasks(tasks) {
  return { list: async () => tasks }
}

test('refOf 把 WitOps 工作项映射成不透明 ref', () => {
  assert.equal(refOf({ type: 3, businessId: 35872 }), 'requirement:35872')
  assert.equal(refOf({ type: 4, businessId: 173768 }), 'workitem:173768')
  assert.equal(refOf({ type: 4, businessId: '' }), null)
  assert.equal(namespaceOf({}), 'witops@prod')
  assert.equal(namespaceOf({ externalNamespace: 'witops@test' }), 'witops@test')
})

test('能力缺失时 provider 降级为 skipped，不抛错', async () => {
  const provider = createProvider({ ctx: {}, config: {} })
  assert.equal(provider.available(), false)
  const result = await provider.claim({ projectId: 'p', taskUid: 't', type: 4, businessId: 1 })
  assert.equal(result.skipped, true)
})

test('provider.claim 带上命名空间、ref 与 type', async () => {
  const { capability, calls } = fakeExternal()
  const provider = createProvider({ ctx: { external: capability }, config: {} })
  await provider.claim({
    projectId: 'p1',
    taskSpaceId: 's1',
    taskUid: 't1',
    taskKey: 'p1::12-01-x',
    type: 4,
    businessId: 173768,
    payload: { code: 'T173768' },
  })
  const call = calls.find((item) => item.method === 'claim')
  assert.equal(call.params.namespace, 'witops@prod')
  assert.equal(call.params.ref, 'workitem:173768')
  assert.equal(call.params.payload.type, 4)
  assert.equal(call.params.taskKey, 'p1::12-01-x')
})

test('linksSource=server 时只读服务端关联', async () => {
  const { capability } = fakeExternal({
    items: [
      {
        id: 'l1',
        namespace: 'witops@prod',
        ref: 'workitem:173768',
        taskKey: 'p1::11-28-quick',
        task_uid: 't1',
        state: 'active',
        payload: { code: 'T173768', title: '快速建模开发', type: 4 },
      },
    ],
  })
  const provider = createProvider({ ctx: { external: capability }, config: {} })
  const links = createLinkIndex({
    ctx: { tasks: fakeTasks([]) },
    config: { linksSource: 'server' },
    provider,
  })
  const found = await links.forItem({ type: 4, id: '173768' })
  assert.equal(found.length, 1)
  assert.equal(found[0].taskKey, 'p1::11-28-quick')
  assert.equal(found[0].state, 'active')

  const story = await links.forItem({ type: 3, id: '35872' })
  assert.equal(story.length, 0)
})

test('linksSource=shadow 用服务端状态补齐文件里的关联', async () => {
  const { capability } = fakeExternal({
    items: [
      {
        id: 'l1',
        namespace: 'witops@prod',
        ref: 'workitem:173768',
        taskKey: 'p1::11-28-quick',
        state: 'conflict',
        payload: { code: 'T173768', type: 4 },
      },
    ],
  })
  const provider = createProvider({ ctx: { external: capability }, config: {} })
  const links = createLinkIndex({
    ctx: {
      tasks: fakeTasks([
        {
          taskKey: 'p1::11-28-quick',
          title: '快速建模开发',
          status: 'in_progress',
          meta: { witops: { businessId: 173768, type: 4, code: 'T173768' } },
        },
      ]),
    },
    config: { linksSource: 'shadow' },
    provider,
  })
  const found = await links.forItem({ type: 4, id: '173768' })
  assert.equal(found.length, 1)
  assert.equal(found[0].taskKey, 'p1::11-28-quick')
  assert.equal(found[0].state, 'conflict')
})
