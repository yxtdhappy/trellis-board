import test from 'node:test'
import assert from 'node:assert/strict'
import {
  auditSpecSource,
  auditSpecSet,
  auditSpecSources,
  summarizeSpecAudit,
} from '../server/services/spec-audit.js'

const rules = (findings) => findings.map((item) => item.rule).sort()

test('spec-audit：filter({ has: dialog.locator(...) }) 会被识别（反例）', () => {
  const source = [
    "const dialog = page.locator('#weint-dialog-right')",
    "const nameInput = dialog.locator('input')",
    "const item = dialog.locator('.ant-form-item').filter({ has: dialog.locator('input') })",
  ].join('\n')
  const findings = auditSpecSource(source, { file: 'CASE-001.spec.ts' })
  assert.deepEqual(rules(findings), ['filter-scope'])
  assert.equal(findings[0].line, 3)
  assert.match(findings[0].message, /page 根的 locator/)
})

test('spec-audit：filter({ has: page.locator(...) }) 合法写法不误报（正例）', () => {
  const source = [
    "const nameInput = dialog.locator('input')",
    "const item = dialog.locator('.ant-form-item').filter({ has: page.locator('input') })",
  ].join('\n')
  assert.deepEqual(auditSpecSource(source, { file: 'CASE-002.spec.ts' }), [])
})

test('spec-audit：字面量 repeat 构造唯一性输入会被识别', () => {
  const source = "const overlongCode = 'a'.repeat(101)\n"
  const findings = auditSpecSource(source, { file: 'CASE-014.spec.ts' })
  assert.deepEqual(rules(findings), ['static-unique-literal'])
})

test('spec-audit：带时间戳的唯一后缀不误报（含动态拼接 repeat）', () => {
  const source = [
    'const ts = Date.now()',
    'const descPrefix = `desc_${ts}_`',
    "const desc100 = (descPrefix + 'f'.repeat(100)).slice(0, 100)",
    "const tpl100 = `${ts}_${'a'.repeat(101)}`",
  ].join('\n')
  assert.deepEqual(auditSpecSource(source, { file: 'CASE-015.spec.ts' }), [])
})

test('spec-audit：写入数据却没有清理钩子会被识别（通用写端点/确认保存/临时前缀）；带 finally 不报', () => {
  const dirtyCategory = [
    "const res = await page.request.post('/api/data-service/category/save', { data: {} })",
    "await page.locator('input').fill('E2E_TMP_1')",
  ].join('\n')
  assert.deepEqual(rules(auditSpecSource(dirtyCategory, { file: 'CASE-030.spec.ts' })), [
    'no-cleanup-hook',
  ])

  const dirtyPolicy = [
    "const resp = page.waitForResponse((r) => r.url().includes('/data-service/policy/save'))",
    "await page.getByRole('button', { name: '确认保存' }).click()",
  ].join('\n')
  assert.deepEqual(rules(auditSpecSource(dirtyPolicy, { file: 'CASE-001.spec.ts' })), [
    'no-cleanup-hook',
  ])

  const dirtyDeleteWithoutFinally = [
    "await page.request.post('/api/orders/delete', { data: { id: 1 } })",
  ].join('\n')
  assert.deepEqual(
    rules(auditSpecSource(dirtyDeleteWithoutFinally, { file: 'CASE-030b.spec.ts' })),
    ['no-cleanup-hook'],
  )

  const clean = [
    "await page.locator('input').fill('E2E_TMP_1')",
    "await page.request.post('/api/data-service/category/delete', { data: {} })",
    'try {',
    '} finally {',
    '}',
  ].join('\n')
  assert.deepEqual(auditSpecSource(clean, { file: 'CASE-031.spec.ts' }), [])
})

test('spec-audit：JSDoc 注释里的示例 URL 不误触发 no-cleanup-hook', () => {
  const readOnlyWithComment = [
    '/** 提交 /policy/save 的只读列表用例 */',
    "await page.locator('input[placeholder=\"输入资源名称\"]').fill('E2E_SEED_READONLY')",
    "await page.request.post('/api/orders/page', { data: {} })",
  ].join('\n')
  assert.deepEqual(auditSpecSource(readOnlyWithComment, { file: 'CASE-002.spec.ts' }), [])
})

test('spec-audit：整行 tr.textContent 快照断言会被识别', () => {
  const source = [
    'const text = trs.map((tr) => (tr.textContent || "").replace(/\\s+/g, " ").trim())',
  ].join('\n')
  assert.deepEqual(rules(auditSpecSource(source, { file: 'CASE-032.spec.ts' })), [
    'row-text-snapshot',
  ])
})

test('spec-audit：只比对数据列不命中 row-text-snapshot', () => {
  const source = [
    'trs.map((tr) => Array.from(tr.querySelectorAll("td[col-key]")).map((td) => td.textContent))',
  ].join('\n')
  assert.deepEqual(auditSpecSource(source, { file: 'CASE-033.spec.ts' }), [])
})

test('spec-audit：跨 spec 共用测试数据字面量会被识别', () => {
  const findings = auditSpecSet([
    { file: 'a.spec.ts', source: "await input.fill('E2E_SHARED_NAME')" },
    { file: 'b.spec.ts', source: "await input.fill('E2E_SHARED_NAME')" },
  ])
  assert.equal(findings.length, 1)
  assert.equal(findings[0].rule, 'static-unique-literal')
  assert.match(findings[0].message, /跨 2 个 spec/)
})

test('spec-audit：各自独立的字面量不报跨文件命中', () => {
  const findings = auditSpecSet([
    { file: 'a.spec.ts', source: "await input.fill('E2E_ONLY_A')" },
    { file: 'b.spec.ts', source: "await input.fill('E2E_ONLY_B')" },
  ])
  assert.deepEqual(findings, [])
})

test('spec-audit：只读搜索框与显式 sharedSeeds 不误报跨 spec static-unique-literal', () => {
  const searchFindings = auditSpecSet([
    {
      file: 'a.spec.ts',
      source: `await page.locator('input[placeholder="请输入搜索关键字"]').fill('E2E_SHARED_SEED')`,
    },
    {
      file: 'b.spec.ts',
      source: `await searchInput(page).fill('E2E_SHARED_SEED')`,
    },
  ])
  assert.deepEqual(searchFindings, [])

  const seededFindings = auditSpecSet(
    [
      { file: 'a.spec.ts', source: "await formInput.fill('E2E_DECLARED_SEED')" },
      { file: 'b.spec.ts', source: "await formInput.fill('E2E_DECLARED_SEED')" },
    ],
    { sharedSeeds: ['E2E_DECLARED_SEED'] },
  )
  assert.deepEqual(seededFindings, [])
})

test('spec-audit：summarizeSpecAudit 生成可读一行摘要', () => {
  const summary = summarizeSpecAudit([
    { file: 'CASE-001.spec.ts', rule: 'filter-scope', line: 12 },
    { file: 'CASE-002.spec.ts', rule: 'filter-scope', line: 9 },
    { file: 'CASE-003.spec.ts', rule: 'row-text-snapshot', line: 4 },
  ])
  assert.match(summary, /spec 静态校验命中 3 条/)
  assert.match(summary, /filter-scope×2/)
  assert.match(summary, /row-text-snapshot×1/)
  assert.equal(summarizeSpecAudit([]), '')
})

test('spec-audit：auditSpecSources 合并单文件与跨文件规则', () => {
  const findings = auditSpecSources([
    {
      file: 'a.spec.ts',
      source: [
        "await input.fill('E2E_SAME_LITERAL')",
        'const x = dialog.locator(".item").filter({ has: dialog.locator("input") })',
      ].join('\n'),
    },
    { file: 'b.spec.ts', source: "await input.fill('E2E_SAME_LITERAL')" },
  ])
  assert.ok(findings.some((item) => item.rule === 'filter-scope'))
  assert.ok(findings.some((item) => item.rule === 'static-unique-literal'))
})
