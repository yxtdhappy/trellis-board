import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeTaskCount, taskCountView } from '../src/lib/project-task-counts.js'
import { normalizeShowTaskCountBadges } from '../src/lib/appearance.js'

test('有效正数完整展示，零任务不渲染徽标', () => {
  for (const count of [1, 99, 100, 1024, Number.MAX_SAFE_INTEGER]) {
    assert.equal(normalizeTaskCount(count), count)
    assert.equal(taskCountView(count, true).label, String(count))
    assert.match(taskCountView(count, true).description, /未归档/)
  }
  assert.equal(taskCountView(0, true), null)
})

test('未知和非法统计不误报为空，关闭偏好后所有徽标都不展示', () => {
  for (const invalid of [
    undefined,
    null,
    -1,
    0.5,
    NaN,
    Infinity,
    '3',
    false,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.equal(normalizeTaskCount(invalid), null)
    assert.equal(taskCountView(invalid, true).label, '—')
    assert.match(taskCountView(invalid, true).description, /暂不可用/)
    assert.equal(taskCountView(invalid, false), null)
  }
  assert.equal(taskCountView(1024, false), null)
  assert.equal(taskCountView(0, false), null)
})

test('本机布尔偏好显式关闭，缺失和非法值恢复默认开启', () => {
  for (const value of [false, 'false']) assert.equal(normalizeShowTaskCountBadges(value), false)
  for (const value of [true, 'true', undefined, null, '', 0, '0', 'invalid']) {
    assert.equal(normalizeShowTaskCountBadges(value), true)
  }
})
