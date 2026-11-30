import test from 'node:test'
import assert from 'node:assert/strict'
import { clientVersionUpdateLabel, readClientUpdateIndicator } from '../src/lib/client-update.js'

test('检测到新版本且自动更新已启用时返回 available 与目标版本号', () => {
  assert.deepEqual(
    readClientUpdateIndicator({
      enabled: true,
      currentVersion: '0.5.26',
      server: 'https://example.com/client-updates',
      latest: { version: ' 0.5.27 ', notes: null, publishedAt: null, size: 1024 },
      updateAvailable: true,
      checkedAt: '2026-11-30T12:00:00Z',
      error: null,
    }),
    {
      available: true,
      latestVersion: '0.5.27',
    },
  )
})

test('未启用更新或无新版本时不显示更新红点', () => {
  assert.deepEqual(
    readClientUpdateIndicator({
      enabled: false,
      updateAvailable: true,
      latest: { version: '0.5.27' },
    }),
    { available: false, latestVersion: null },
  )
  assert.deepEqual(
    readClientUpdateIndicator({
      enabled: true,
      updateAvailable: false,
      latest: { version: '0.5.26' },
    }),
    { available: false, latestVersion: null },
  )
})

test('空值或非法负载返回 null', () => {
  assert.equal(readClientUpdateIndicator(null), null)
  assert.equal(readClientUpdateIndicator(undefined), null)
  assert.equal(readClientUpdateIndicator('invalid'), null)
})

test('根据更新状态生成客户端版本号提示文案', () => {
  assert.deepEqual(
    clientVersionUpdateLabel({
      version: '0.5.26',
      updateAvailable: true,
      latestVersion: '0.5.27',
    }),
    {
      ariaLabel: '客户端版本 v0.5.26，发现新版本 v0.5.27，点击更新',
      tooltip: '发现新版本 v0.5.27，点击更新',
    },
  )
  assert.deepEqual(
    clientVersionUpdateLabel({
      version: '0.5.26',
      updateAvailable: true,
      latestVersion: null,
    }),
    {
      ariaLabel: '客户端版本 v0.5.26，发现新版本，点击更新',
      tooltip: '发现新版本，点击更新',
    },
  )
  assert.deepEqual(
    clientVersionUpdateLabel({
      version: '0.5.26',
      updateAvailable: false,
    }),
    {
      ariaLabel: '客户端版本 v0.5.26，检查更新',
      tooltip: '检查客户端更新',
    },
  )
})
