import test from 'node:test'
import assert from 'node:assert/strict'
import { pluginEventsPath, pluginHttpBase } from '../src/lib/plugin-endpoint.ts'

test('客户端模式用宿主的 secret 前缀，避免落到服务端 401', () => {
  assert.equal(
    pluginHttpBase({
      pluginId: 'witops-core',
      clientMode: true,
      secret: 'dev-local-plugin-secret',
    }),
    '/local-plugin/s/dev-local-plugin-secret/witops-core',
  )
  assert.equal(
    pluginEventsPath({
      pluginId: 'witops-core',
      clientMode: true,
      secret: 'dev-local-plugin-secret',
    }),
    '/local-plugin/s/dev-local-plugin-secret/witops-core/__events',
  )
})

test('服务端模式仍走 /api/plugins 与 /api/events', () => {
  assert.equal(
    pluginHttpBase({ pluginId: 'witops-core', clientMode: false, secret: 'x' }),
    '/api/plugins/witops-core',
  )
  assert.equal(
    pluginEventsPath({ pluginId: 'witops-core', clientMode: false }),
    '/api/events?topics=witops-core',
  )
})

test('客户端模式缺少 secret 时回退到 /api/plugins，不产生半截路径', () => {
  assert.equal(pluginHttpBase({ pluginId: 'a', clientMode: true, secret: '' }), '/api/plugins/a')
  assert.equal(pluginHttpBase({ pluginId: 'a', clientMode: true }), '/api/plugins/a')
  assert.equal(
    pluginEventsPath({ pluginId: 'a', clientMode: true, secret: '  ' }),
    '/api/events?topics=a',
  )
})

test('插件 id 与自定义前缀都做转义与去尾斜杠', () => {
  assert.equal(
    pluginHttpBase({ pluginId: 'a b/c', clientMode: true, secret: 'sec', localBase: '/lp/' }),
    '/lp/s/sec/a%20b%2Fc',
  )
})
