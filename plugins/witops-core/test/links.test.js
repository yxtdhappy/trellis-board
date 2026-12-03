import test from 'node:test'
import assert from 'node:assert/strict'
import { createLinkIndex } from '../server/services/links.js'

function providerWith(items) {
  return {
    available: () => true,
    async list() {
      return { items }
    },
  }
}

test('links：同一 taskUid 的文件行与服务端行合并为一条', async () => {
  const links = createLinkIndex({
    ctx: {
      tasks: {
        async list() {
          return [
            {
              taskKey: 'uuid::12-03-active',
              uid: 'uid-active',
              title: '活跃任务',
              status: 'planning',
              meta: { witops: { type: 4, businessId: '10001', code: 'T10001' } },
            },
          ]
        },
      },
    },
    config: { linksSource: 'shadow' },
    provider: providerWith([
      {
        taskUid: 'uid-active',
        taskKey: 'repo::12-03-active',
        namespace: 'witops@prod',
        ref: 'workitem:10001',
        state: 'active',
        id: 'ref-1',
        payload: { code: 'T10001' },
      },
    ]),
  })
  const found = await links.forItem({ type: 4, id: '10001' })
  assert.equal(found.length, 1)
  assert.equal(found[0].taskUid, 'uid-active')
  assert.equal(found[0].state, 'active')
  assert.equal(found[0].linkId, 'ref-1')
})

test('links：归档任务只存在于服务端时仍可读出', async () => {
  const links = createLinkIndex({
    ctx: {
      tasks: {
        async list() {
          return []
        },
      },
    },
    config: { linksSource: 'shadow' },
    provider: providerWith([
      {
        taskUid: 'uid-old',
        taskKey: 'repo::archive/2026-11/12-03-old',
        namespace: 'witops@prod',
        ref: 'workitem:10002',
        state: 'active',
        archived: true,
        payload: { code: 'T10002' },
      },
    ]),
  })
  const found = await links.forItem({ type: 4, id: '10002' })
  assert.equal(found.length, 1)
  assert.equal(found[0].archived, true)
  assert.equal(found[0].relativeDir, 'archive/2026-11/12-03-old')
})
