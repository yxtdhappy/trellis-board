import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 防复发守卫：插件目录内不得混入真实项目的开发态 token（任务号、账号、本地地址、
 * 内部服务名、业务文案、真实实体 id）。禁止 token 以片段拼接构造，避免本文件自命中。
 */
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SELF = path.basename(fileURLToPath(import.meta.url))

const SKIP_DIRS = new Set(['node_modules', 'workspace', 'test-results', '.git'])
const BINARY_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.zip', '.gz'])

// 每个禁止 token 都拆成片段拼接，本文件源码里不出现完整字面量。
const FORBIDDEN = [
  // 真实任务号（前缀 + 8 个后缀）
  ...['48', '56', '60', '62', '70', '72', '80', '82'].map((suffix) => 'T' + '1744' + suffix),
  // 真实账号
  'K' + 'YF',
  // 本地开发地址与路径
  '127.0.0.1' + ':' + '5174',
  // 内部服务名
  'mdp-' + 'backend-',
  // 业务路由前缀
  '#/' + 'ds/',
  // 真实 spec 文件名前缀
  'ds-' + 'curated',
  'ds-' + 'platform-code',
  // 真实业务文案
  '平台' + '结果码',
  '数据服务' + '分类管理',
  // 真实需求号（R 前缀或 requirement: 前缀的 5 位号）
  ...['82', '74', '78', '88'].map((suffix) => '358' + suffix),
  // 真实运行号前缀（sc-<ms-timestamp>-<suffix>）
  'sc-' + '179',
  // 真实用例标题片段
  '分类树' + '筛选',
  '查看日志' + '联动',
  // 真实业务页面 / 组件 / 字段 / 文案
  '#/' + 'apiCat',
  'category' + '-parent-bar',
  'Api' + 'BasicStep',
  '接口' + '名称',
  'policy' + '-form-error',
  'IP 名单' + '总长',
  'sortField=' + 'callCount',
  '调用' + '次数',
  '结果码' + '多选',
  // 真实个人账号（fixture 默认账号）
  'y' + 'hj',
]

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(path.join(dir, entry.name), out)
      continue
    }
    if (!entry.isFile()) continue
    if (entry.name === SELF) continue
    if (BINARY_EXTS.has(path.extname(entry.name).toLowerCase())) continue
    out.push(path.join(dir, entry.name))
  }
  return out
}

function findHits() {
  const hits = []
  for (const file of walk(PLUGIN_ROOT)) {
    let content
    try {
      content = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (content.includes('\u0000')) continue
    const lines = content.split(/\r?\n/)
    for (const token of FORBIDDEN) {
      lines.forEach((line, index) => {
        if (line.includes(token)) {
          hits.push(`${path.relative(PLUGIN_ROOT, file)}:${index + 1} 命中 ${token}`)
        }
      })
    }
  }
  return hits
}

test('仓库卫生：插件目录内不存在真实项目开发态 token', () => {
  const hits = findHits()
  assert.deepEqual(hits, [], `发现禁止 token:\n${hits.join('\n')}`)
})
