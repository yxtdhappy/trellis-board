import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { normalizePluginConfigDocument } from '@trellis-board/server/plugins/config.js'
import { createAccountsService } from '../../../plugins/accounts-core/server/services/accounts.js'
import { createDesktopSecrets } from '../plugin-host/secrets.js'
import { writeSecretRef } from '@trellis-board/server/plugins/secrets.js'

function harness(t, persisted = { value: null }) {
  const dataDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-desktop-secrets-'))
  const input = new PassThrough()
  const output = new PassThrough()
  const lines = createInterface({ input: output })
  const state = { fail: false, reply: true, operations: [] }
  lines.on('line', (line) => {
    const message = JSON.parse(line)
    state.operations.push(message.operation)
    if (!state.reply) return
    if (state.fail && (!state.failOperation || state.failOperation === message.operation))
      input.write(
        `${JSON.stringify({ event: 'secrets-result', id: message.id, error: 'failed' })}\n`,
      )
    else {
      if (message.operation === 'save') persisted.value = structuredClone(message.document)
      input.write(
        `${JSON.stringify({ event: 'secrets-result', id: message.id, value: message.operation === 'load' ? persisted.value : true })}\n`,
      )
    }
  })
  const store = createDesktopSecrets({ dataDir, input, output, timeoutMs: 100 })
  t.after(() => {
    store.close()
    lines.close()
    input.destroy()
    output.destroy()
    fs.rmSync(dataDir, { recursive: true, force: true })
  })
  return { store, dataDir, state, input }
}

test('保存、并发修改和清除跨宿主重新创建保留', async (t) => {
  const persisted = { value: null }
  const first = harness(t, persisted)
  await Promise.all([
    first.store.set('accounts-core/a', 'one'),
    first.store.set('witops-core/b', 'two'),
  ])
  const second = harness(t, persisted)
  assert.deepEqual(Object.fromEntries(await second.store.snapshot()), {
    'accounts-core/a': 'one',
    'witops-core/b': 'two',
  })
  await second.store.set('accounts-core/a', 'new')
  await second.store.delete('witops-core/b')
  const third = harness(t, persisted)
  assert.deepEqual(Object.fromEntries(await third.store.snapshot()), { 'accounts-core/a': 'new' })
})

test('迁移旧 AES 文件成功后才删除，持久副本优先且删除不复活', async (t) => {
  const persisted = { value: null }
  const first = harness(t, persisted)
  const legacy = path.join(first.dataDir, 'secrets.json')
  writeSecretRef(legacy, 'accounts-core/a', 'old')
  first.state.fail = true
  first.state.failOperation = 'save'
  await assert.rejects(first.store.snapshot(), /失败/)
  assert.equal(fs.existsSync(legacy), true)
  first.state.fail = false
  assert.equal((await first.store.snapshot()).get('accounts-core/a'), 'old')
  assert.equal(fs.existsSync(legacy), false)
  await first.store.delete('accounts-core/a')
  writeSecretRef(legacy, 'accounts-core/a', 'stale')
  assert.equal((await first.store.snapshot()).has('accounts-core/a'), false)
})

test('写失败保留原值，通道关闭和超时明确失败', async (t) => {
  const persisted = { value: { version: 1, refs: { 'accounts-core/a': 'old' } } }
  const h = harness(t, persisted)
  h.state.fail = true
  h.state.failOperation = 'save'
  await assert.rejects(h.store.set('accounts-core/a', 'new'), /失败/)
  assert.equal(persisted.value.refs['accounts-core/a'], 'old')
  assert.deepEqual(h.state.operations, ['load', 'save'])
  h.state.fail = false
  h.state.reply = false
  await assert.rejects(h.store.snapshot(), /超时/)
  h.store.close()
  await assert.rejects(h.store.snapshot(), /关闭/)
})

test('独立存储不会串用其他用户凭据，损坏格式拒绝读取', async (t) => {
  const a = harness(t)
  const b = harness(t)
  await a.store.set('accounts-core/a', 'user-a')
  assert.equal((await b.store.snapshot()).size, 0)
  const bad = harness(t, { value: { version: 1, refs: { invalid: 'bad' } } })
  await assert.rejects(bad.store.snapshot(), /格式无效/)
})

test('新保存密码允许 enc:v1 前缀，超时后禁止继续写入', async (t) => {
  const h = harness(t)
  await h.store.set('accounts-core/a', 'enc:v1:literal-password')
  assert.equal((await h.store.snapshot()).get('accounts-core/a'), 'enc:v1:literal-password')
  h.state.reply = false
  await assert.rejects(h.store.set('accounts-core/a', 'uncertain'), /超时/)
  h.state.reply = true
  await assert.rejects(h.store.set('accounts-core/a', 'next'), /关闭/)
})

test('配置 secret 引用使用持久快照，不重新读取已清理的临时文件', () => {
  const result = normalizePluginConfigDocument(
    { plugins: [{ id: 'demo', config: { token: 'secret:demo/token' } }] },
    {
      secretsFile: 'missing-secrets.json',
      secretRefs: new Map([['demo/token', 'persisted']]),
    },
  )
  assert.equal(result.plugins[0].config.token, 'persisted')
  assert.equal(result.plugins[0].configSource, 'secret')
})

test('统一账号读取存储失败不误报密码未设置', async () => {
  const service = await createAccountsService({
    config: {},
    ctx: {
      store: {
        get: async (key) =>
          key === 'accounts'
            ? [{ id: 'acc-1', username: 'test' }]
            : [{ id: 'witops', accountId: 'acc-1', enabled: true }],
      },
      secrets: {
        get: async () => {
          throw new Error('sensitive error')
        },
      },
      error: (code, message) => Object.assign(new Error(message), { code }),
    },
  })
  await assert.rejects(
    service.resolveCredential({ system: 'witops' }),
    (error) => error.code === 1001 && error.message === '账号密码读取失败，请检查凭据存储',
  )
})
