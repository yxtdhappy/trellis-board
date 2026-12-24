import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createHarness,
  startHttpServer,
  waitFor,
} from '@trellis-board/test-support/plugin-runtime.js'
import {
  loadOutlineEvidence,
  outlineIssueMessages,
  validateOutline,
  validateOutlineWithEvidence,
} from '../server/services/outline-validation.js'
import { appConfig, writeAppTree, writeFakeScenario } from './fixtures/app-fixtures.js'

const ID = 'scenario-copilot'
const MODULE = fileURLToPath(new URL('../index.js', import.meta.url))

const API_SNAPSHOT = {
  version: 1,
  capturedAt: '2026-12-16T03:30:00.000Z',
  url: 'https://app.example.test/#/api',
  framework: 'weareint',
  elements: [
    { tag: 'li', cls: 'ant-pagination-item', selector: '.ant-pagination-item' },
    { tag: 'li', cls: 'ant-pagination-item-link', selector: '.ant-pagination-item-link' },
    { tag: 'div', cls: 'ant-select-selection', selector: '.ant-select-selection' },
    { tag: 'div', cls: 'ant-select', selector: '.ant-select' },
    { tag: 'input', cls: 'ant-checkbox-input', selector: '.ant-checkbox-input' },
    { tag: 'tr', cls: 've-table-body-tr', selector: '.ve-table-body-tr' },
  ],
  textSample: ['名称', '请输入名称', '20条/页'],
}

const codes = (result) => result.issues.map((issue) => issue.code)
const blocking = (result) =>
  result.issues.filter((issue) => issue.severity === 'block').map((issue) => issue.code)

test('weareint 类名校验：.ve-pagination 不存在，按快照提示真实分页类并阻断', () => {
  const result = validateOutline({
    content: '# 大纲\n\n1. 断言分页区 `.ve-pagination` 显示 `/共 \\d+ 项数据/`。\n',
    snapshot: API_SNAPSHOT,
  })
  assert.equal(result.blocked, true)
  assert.deepEqual(blocking(result), ['weareint-class-unknown'])
  const issue = result.issues[0]
  assert.equal(issue.line, 3)
  assert.match(issue.message, /\.ve-pagination 不存在于 weareint-web-tools/)
  assert.match(issue.message, /\.weint-pagination/)
  assert.match(issue.message, /\.ant-pagination-item/)

  // 真实存在的 weareint 类不报。
  const clean = validateOutline({
    content:
      '# 大纲\n\n1. 断言 `.ve-table-body-tr`、`.ve-checkbox`、`.weint-dialog.dialog-active` 可见。\n',
    snapshot: API_SNAPSHOT,
  })
  assert.deepEqual(clean.issues, [])
  assert.equal(clean.blocked, false)
})

test('快照家族冲突：.weint-select 与页面 .ant-select 不一致时告警', () => {
  const result = validateOutline({
    content: '# 大纲\n\n1. 用 `.weint-select` 定位「应用类型」。\n',
    snapshot: API_SNAPSHOT,
  })
  assert.equal(result.blocked, false)
  const issue = result.issues.find((item) => item.code === 'snapshot-class-family-mismatch')
  assert.ok(issue)
  assert.equal(issue.severity, 'warn')
  assert.match(issue.message, /\.ant-select/)
})

test('AntD 版本类名：1.7.8 快照下的 v4 类名阻断', () => {
  const result = validateOutline({
    content: '# 大纲\n\n1. 点击 `.ant-select-item-option` 选择 Java。\n',
    snapshot: API_SNAPSHOT,
  })
  assert.equal(result.blocked, true)
  assert.deepEqual(blocking(result), ['antd-version-class-mismatch'])
  assert.match(result.issues[0].message, /ant-select-dropdown-menu-item/)
})

test('知识库「明确不存在」：匹配时阻断，路由不一致时不误用别的页面知识', () => {
  const knowledge = [
    '# run-001 示例分类',
    '',
    '- 目标路由：`#/items`。',
    '## 明确不存在',
    '- 不存在 `.sample-parent-bar` 占位。',
    '- 不存在「确认提交」「待提交」按钮。',
  ].join('\n')
  const matching = validateOutline({
    content:
      '# 大纲\n\n- 目标路由 `#/items`\n\n1. 断言 `.sample-parent-bar` 可见并点击「确认提交」。\n',
    knowledgeText: knowledge,
  })
  assert.equal(matching.blocked, true)
  assert.deepEqual(
    matching.issues.filter((item) => item.code === 'knowledge-forbidden').map((item) => item.line),
    [5, 5],
  )
  assert.ok(matching.issues.some((item) => item.message.includes('.sample-parent-bar')))
  assert.ok(matching.issues.some((item) => item.message.includes('确认提交')))

  // 另一页面的知识不适用：大纲路由是 #/api，不能被 #/items 的“不存在”规则拦截。
  const otherPage = validateOutline({
    content: '# 大纲\n\n- 目标路由 `#/api`\n\n1. 输入占位 `请输入名称/路径`。\n',
    knowledgeText:
      '# run-001 #/items\n\n- 目标路由：`#/items`。\n- 不存在 placeholder 为「请输入名称/路径」的输入框。\n',
  })
  assert.deepEqual(otherPage.issues, [])
})

test('校验文案正则：placeholder 兜底告警，证据给出真实文案时阻断', () => {
  const outline =
    '# 大纲\n\n1. 不填内容点「保存」，断言应用名称下方出现必填提示 `/必填|请输入/`。\n'

  const withoutEvidence = validateOutline({ content: outline })
  const warn = withoutEvidence.issues.find((item) => item.code === 'placeholder-copy-in-validation')
  assert.ok(warn)
  assert.equal(warn.severity, 'warn')
  assert.equal(withoutEvidence.blocked, false)

  const withEvidence = validateOutline({
    content: outline,
    extraTexts: ['应用名称不能为空', '应用编码不能为空'],
  })
  const block = withEvidence.issues.find((item) => item.code === 'placeholder-copy-in-validation')
  assert.ok(block)
  assert.equal(block.severity, 'block')
  assert.match(block.message, /应用名称不能为空/)
  assert.equal(withEvidence.blocked, true)

  // T174452 探索观察里两个中文斜杠之间出现 input[placeholder="请输入..."] 不能误报成 JS 正则字面量
  const proseWithSlashes = validateOutline({
    content:
      '# 大纲\n\n## 探索观察\n- 错误提示弹窗，来源为 预览/版本），其中 `input[placeholder="请输入模拟来源 IPv4"]` 同排；按钮文案为 加载中/重试。\n',
  })
  assert.equal(
    proseWithSlashes.issues.some((item) => item.code === 'placeholder-copy-in-validation'),
    false,
  )
})

test('maxlength 截断：101 字符 + 超长文案告警/有约束时阻断，一致的断言不误报', () => {
  // run-010 CASE-010 形态：大纲自身没写 maxlength，只能从消息推断上限 → 告警。
  const hinted = validateOutline({
    content: '# 大纲\n\n4. 名称输入 101 个字符，断言出现「名称不能超过 100 个字符」。\n',
  })
  const warn = hinted.issues.find((item) => item.code === 'maxlength-overflow-assertion')
  assert.ok(warn)
  assert.equal(warn.severity, 'warn')
  assert.match(warn.message, /上限 100 字符/)

  // 大纲/证据确认 maxlength=100 后才阻断。
  const declared = validateOutline({
    content:
      '# 大纲\n\n2. 断言应用名称输入框 `maxlength` 为 `100`。\n3. 在应用名称输入 101 个 `A`，断言出现「应用名称不能超过 100 个字符」。\n',
  })
  const block = declared.issues.find((item) => item.code === 'maxlength-overflow-assertion')
  assert.ok(block)
  assert.equal(block.severity, 'block')
  assert.match(block.message, /maxlength=100/)

  const contract = {
    components: [
      {
        name: 'ItemBasicStep',
        selectors: ['item-basic-step'],
        labels: ['名称'],
        constraints: [{ label: '名称', maxLength: 100 }],
      },
    ],
  }
  const fromContract = validateOutline({
    content: '# 大纲\n\n4. 名称输入 101 个字符，断言出现「名称不能超过 100 个字符」。\n',
    appContract: contract,
  })
  assert.equal(fromContract.blocked, true)
  assert.deepEqual(blocking(fromContract), ['maxlength-overflow-assertion'])

  // run-011 的正确写法：101 字符后断言输入值被截断到 100，不报。
  const consistent = validateOutline({
    content:
      '# 大纲\n\n2. 断言应用名称输入框 `maxlength` 为 `100`。\n3. 在应用名称输入 101 个 `A`，断言输入框值长度不超过 100（受 `maxlength` 限制）。\n',
  })
  assert.ok(!codes(consistent).includes('maxlength-overflow-assertion'))

  // 文本域累加字符（run-002）不是“输入 N 个字符”的输入框场景，不误报。
  const textarea = validateOutline({
    content:
      '# 大纲\n\n6. 把列表替换为 124 行条目（共 1000 字符）后预览；把末行改为 1001 字符，断言 `.sample-form-error` 为 `数量不能超过 1000 个字符`。\n',
  })
  assert.ok(!codes(textarea).includes('maxlength-overflow-assertion'))
})

test('默认字段首次点击方向：与「默认降序、再点切升序」矛盾时告警', () => {
  const outline = [
    '# 大纲',
    '',
    '1. `goto` 后断言首个请求 `sortField=count`、`sortDirection=DESC`（初始按计数降序但不显示默认排序标识）。',
    '2. 点击「计数」表头，断言请求 `sortDirection=DESC`、`current=1`。',
    '3. 再次点击「计数」表头，断言请求 `sortDirection=ASC`。',
  ].join('\n')
  const result = validateOutline({ content: outline })
  const issue = result.issues.find((item) => item.code === 'default-sort-first-click')
  assert.ok(issue)
  assert.equal(issue.severity, 'warn')
  assert.equal(issue.line, 4)
  assert.match(issue.message, /默认已按 计数 降序/)

  // 首点断言切 ASC（产品真实语义）时不报。
  const aligned = validateOutline({
    content: outline.replace(
      '2. 点击「计数」表头，断言请求 `sortDirection=DESC`',
      '2. 点击「计数」表头，断言请求 `sortDirection=ASC`',
    ),
  })
  assert.ok(!codes(aligned).includes('default-sort-first-click'))
})

test('证据加载：按 stateKey 哈希/路由找页面快照，knowledgePath 区分 md 与 json', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-outline-evidence-'))
  try {
    const ws = path.join(dir, 'ws')
    const runs = path.join(ws, 'runs')
    await mkdir(runs, { recursive: true })
    const stateKey = 'requirement:101::outline-a.md'
    const hash = createHash('sha256').update(stateKey).digest('hex').slice(0, 16)
    await writeFile(
      path.join(runs, `key-${hash}.snapshot.json`),
      JSON.stringify(API_SNAPSHOT),
      'utf8',
    )
    const knowledgePath = path.join(dir, 'knowledge.md')
    await writeFile(knowledgePath, '# 知识\n\n目标路由 #/api\n- 不存在 `.foo-bar`\n', 'utf8')
    const fromState = loadOutlineEvidence({ stateKey, workspaceDir: ws, knowledgePath })
    assert.equal(fromState.snapshot?.url, API_SNAPSHOT.url)
    assert.match(fromState.knowledgeText, /不存在/)

    // 没有 stateKey 命中时按大纲路由匹配快照。
    const fromRoute = loadOutlineEvidence({
      content: '# 大纲\n\n目标路由 #/api',
      workspaceDir: ws,
    })
    assert.equal(fromRoute.snapshot?.url, API_SNAPSHOT.url)

    // app-contract JSON 走 appContract，不混进 knowledgeText。
    const contractPath = path.join(dir, 'contract.json')
    const contract = { components: [{ name: 'X', selectors: ['x-root'], labels: [] }] }
    await writeFile(contractPath, JSON.stringify(contract), 'utf8')
    const fromContract = loadOutlineEvidence({ knowledgePath: contractPath })
    assert.equal(fromContract.appContract.components[0].name, 'X')
    assert.equal(fromContract.knowledgeText, '')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('validateOutlineWithEvidence：warnings 是可直接展示的字符串列表', () => {
  const result = validateOutlineWithEvidence({
    content: '# 大纲\n\n1. 断言 `.ve-pagination` 可见。\n',
    snapshot: API_SNAPSHOT,
  })
  assert.equal(result.blocked, true)
  assert.ok(
    result.warnings.includes(
      'line 3 [weareint-class-unknown] 大纲类 .ve-pagination 不存在于 weareint-web-tools（应使用 .weint-pagination（容器）/ .ant-pagination-*（分页项））；页面快照中可见 .ant-pagination-item、.ant-pagination-item-link',
    ),
  )
  assert.deepEqual(outlineIssueMessages(result.issues), result.warnings)
})

async function post(baseUrl, route, body) {
  const response = await fetch(`${baseUrl}/api/plugins/${ID}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

test('插件集成：保存返回校验结果，下发前硬矛盾阻断、仅告警则放行并随运行留痕', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scenario-outline-gate-'))
  const tree = writeAppTree(dir)
  const fake = writeFakeScenario(dir)
  const ws = path.join(dir, 'ws')
  const runs = path.join(ws, 'runs')
  await mkdir(runs, { recursive: true })
  await writeFile(path.join(runs, 'key-route.snapshot.json'), JSON.stringify(API_SNAPSHOT), 'utf8')
  const harness = await createHarness({
    plugins: [
      {
        id: ID,
        module: MODULE,
        enabled: true,
        config: appConfig({ dir, fake, ...tree }),
      },
    ],
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  try {
    const state = harness.supervisor.plugins.get(ID)
    assert.equal(state.status, 'running', `${ID} 未运行: ${state.lastError}`)

    const badOutline =
      '# 坏大纲\n\n- 目标路由：`#/api`\n\n### CASE-001 分页\n\n1. 断言 `.ve-pagination` 可见。\n'
    const saved = await post(http.baseUrl, '/outlines/save', {
      name: 'bad-outline.md',
      content: badOutline,
      route: '/api',
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.outlineBlocked, true)
    assert.ok(saved.body.outlineIssues.some((item) => item.code === 'weareint-class-unknown'))
    assert.ok(saved.body.warnings.some((item) => item.includes('.ve-pagination')))

    // 下发前门禁：硬矛盾直接拒绝，不 spawn CLI。
    const blocked = await post(http.baseUrl, '/runs', {
      requirementId: '101',
      title: '需求 101',
      outline: 'bad-outline.md',
      targetUrl: 'https://app.example.test/#/api',
      noRun: true,
    })
    assert.notEqual(blocked.status, 202)
    const blockedText = JSON.stringify(blocked.body)
    assert.match(blockedText, /大纲与页面证据不一致/)
    assert.match(blockedText, /ve-pagination/)

    // 只有 warn 级问题：放行，warnings 随运行记录带出。
    const warnOutline =
      '# 提示大纲\n\n- 目标路由：`#/api`\n\n### CASE-001 必填\n\n1. 不填内容点「保存」，断言出现必填提示 `/必填|请输入/`。\n'
    const savedWarn = await post(http.baseUrl, '/outlines/save', {
      name: 'warn-outline.md',
      content: warnOutline,
      route: '/api',
    })
    assert.equal(savedWarn.status, 200)
    assert.equal(savedWarn.body.outlineBlocked, false)
    assert.ok(
      savedWarn.body.outlineIssues.some((item) => item.code === 'placeholder-copy-in-validation'),
    )

    const started = await post(http.baseUrl, '/runs', {
      requirementId: '101',
      title: '需求 101',
      outline: 'warn-outline.md',
      targetUrl: 'https://app.example.test/#/api',
      noRun: true,
    })
    assert.equal(started.status, 202)
    assert.ok(started.body.run.outlineWarnings.length >= 1)
    assert.ok(
      started.body.run.outlineWarnings.some((item) =>
        item.includes('placeholder-copy-in-validation'),
      ),
    )
    let latest = null
    const settled = await waitFor(
      async () => {
        const { run: current } = await fetch(
          `${http.baseUrl}/api/plugins/${ID}/run?id=${started.body.run.id}`,
        ).then((response) => response.json())
        latest = current
        return ['experimental', 'failed', 'succeeded'].includes(current?.status)
      },
      { timeoutMs: 20_000, intervalMs: 50 },
    )
    assert.ok(settled, `运行未到终态: ${JSON.stringify(latest)}`)
    assert.equal(latest.status, 'experimental')
    assert.ok(latest.outlineIssues.some((item) => item.code === 'placeholder-copy-in-validation'))
  } finally {
    await http.close()
    await harness.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})
