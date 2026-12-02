import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveRuntimeRole } from '../src/lib/role.ts'

test('角色解析优先级：URL query > 注入 > 构建变量 > 默认 server', () => {
  assert.equal(
    resolveRuntimeRole({ search: '?role=client', injected: 'server', build: 'server' }),
    'client',
  )
  assert.equal(
    resolveRuntimeRole({ search: '?role=server', injected: 'client', build: 'client' }),
    'server',
  )
  assert.equal(resolveRuntimeRole({ search: '', injected: 'client', build: 'server' }), 'client')
  assert.equal(resolveRuntimeRole({ search: '', injected: undefined, build: 'client' }), 'client')
  assert.equal(resolveRuntimeRole({ search: '', injected: null, build: undefined }), 'server')
  assert.equal(
    resolveRuntimeRole({ search: '?role=weird', injected: undefined, build: undefined }),
    'server',
  )
})
