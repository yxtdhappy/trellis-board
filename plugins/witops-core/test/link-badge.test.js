import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

/** 面板脚本是经典脚本（无 ESM），用 vm 加载同一份文件，保证测的是运行中的实现。 */
function loadBadge() {
  const source = fs.readFileSync(new URL('../panel/link-badge.js', import.meta.url), 'utf8')
  const sandbox = { globalThis: {} }
  vm.runInNewContext(source, sandbox)
  return sandbox.globalThis.WitopsLinkBadge
}

const badge = loadBadge()

test('冲突与预占有明确徽标文案，其他状态保持安静', () => {
  const conflict = JSON.parse(JSON.stringify(badge.describe({ state: 'conflict' })))
  assert.deepEqual(conflict, {
    state: 'conflict',
    label: '冲突',
    className: 'is-warn',
    hint: '外部内容被多个任务同时声明，需在 Trellis 侧裁决',
  })
  const reserved = badge.describe({ state: 'reserved' })
  assert.equal(reserved.label, '待同步')
  assert.equal(reserved.className, 'is-pending')

  for (const task of [{ state: 'active' }, {}, null]) {
    const described = badge.describe(task)
    assert.equal(described.label, '')
    assert.equal(described.className, '')
  }
  assert.deepEqual([...badge.states].sort(), ['conflict', 'reserved'])
})
