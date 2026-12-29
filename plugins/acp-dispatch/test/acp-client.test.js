import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveSpawnTarget } from '../server/services/acp-client.js'

test('resolveSpawnTarget：Windows 下 .cmd/.bat 经 cmd.exe 启动，其余直启', () => {
  const win = { platform: 'win32', env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' } }

  const cmd = resolveSpawnTarget('C:\\fake\\bin\\opencode.cmd', ['acp'], win)
  assert.equal(cmd.command, 'C:\\Windows\\system32\\cmd.exe')
  assert.deepEqual(cmd.args, ['/d', '/s', '/c', '"C:\\fake\\bin\\opencode.cmd acp"'])
  assert.equal(cmd.windowsVerbatimArguments, true)

  // 带空格的路径与参数各自加引号，整行再包一层交给 /s /c。
  const spaced = resolveSpawnTarget('C:\\Program Files\\oc.cmd', ['--flag', 'a b'], win)
  assert.deepEqual(spaced.args, ['/d', '/s', '/c', '""C:\\Program Files\\oc.cmd" --flag "a b""'])

  // .exe 不绕 shell，避免多一层引号损耗。
  const exe = resolveSpawnTarget('C:\\bin\\opencode.exe', ['acp'], win)
  assert.equal(exe.command, 'C:\\bin\\opencode.exe')
  assert.deepEqual(exe.args, ['acp'])
  assert.equal(exe.windowsVerbatimArguments, false)

  // 非 Windows 平台完全不动。
  const posix = resolveSpawnTarget('/usr/bin/opencode', ['acp'], {
    platform: 'linux',
    env: {},
  })
  assert.equal(posix.command, '/usr/bin/opencode')
  assert.deepEqual(posix.args, ['acp'])
  assert.equal(posix.windowsVerbatimArguments, false)
})
