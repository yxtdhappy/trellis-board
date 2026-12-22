import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const PANEL_IDS = [
  'detail-dialog',
  'detail-title',
  'detail-meta',
  'detail-parent',
  'detail-desc',
  'detail-children',
  'detail-attachments',
  'detail-trellis',
  'detail-error',
  'detail-link',
  'detail-refresh',
  'detail-close',
]

class FakeNode {
  constructor(tag) {
    this.tag = tag
    this.children = []
    this.attrs = new Map()
    this.className = ''
    this.dataset = {}
    this.hidden = false
    this.open = false
    this.disabled = false
    this._text = ''
  }

  set textContent(value) {
    this._text = String(value ?? '')
    this.children = []
  }

  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join('')
  }

  appendChild(child) {
    this.children.push(child)
    return child
  }

  append(...nodes) {
    for (const node of nodes) this.appendChild(node)
  }

  replaceChildren(...nodes) {
    this.children = []
    this._text = ''
    this.append(...nodes)
  }

  setAttribute(name, value) {
    this.attrs.set(name, String(value))
  }

  getAttribute(name) {
    return this.attrs.get(name) ?? null
  }

  removeAttribute(name) {
    this.attrs.delete(name)
  }

  addEventListener(type, handler) {
    this.listeners ??= {}
    this.listeners[type] = [...(this.listeners[type] ?? []), handler]
  }

  showModal() {
    this.open = true
  }

  click() {
    if (this.disabled) return
    for (const handler of this.listeners?.click ?? []) handler({ type: 'click' })
  }

  close() {
    this.open = false
  }
}

function createDom() {
  const registry = new Map(PANEL_IDS.map((id) => [id, new FakeNode('div')]))
  registry.get('detail-dialog').tag = 'dialog'
  return {
    registry,
    document: {
      getElementById: (id) => registry.get(id) ?? null,
      createElement: (tag) => new FakeNode(tag),
      createTextNode: (value) => {
        const node = new FakeNode('#text')
        node._text = String(value ?? '')
        return node
      },
      createDocumentFragment: () => new FakeNode('#fragment'),
    },
  }
}

/** 面板脚本是经典脚本，按 index.html 的顺序在同一 vm 里加载。 */
function loadPanel(bridge, dom, { linkDialog = null } = {}) {
  const sandbox = { document: dom.document, console, setTimeout }
  sandbox.window = sandbox
  vm.createContext(sandbox)
  for (const file of ['sanitize-html.js', 'views/detail.js']) {
    const source = fs.readFileSync(new URL(`../panel/${file}`, import.meta.url), 'utf8')
    vm.runInContext(source, sandbox)
  }
  return sandbox.WitopsDetail.create({ bridge, linkDialog })
}

function elementTags(node, output = []) {
  for (const child of node.children) {
    if (child.tag === '#text') continue
    // 真实 DOM 里 DocumentFragment 会被摊平，假的这一层保留显式节点。
    if (child.tag !== '#fragment') output.push(child.tag)
    elementTags(child, output)
  }
  return output
}

function fakeBridge(payloads) {
  const calls = []
  return {
    calls,
    async get(path) {
      calls.push(path)
      for (const [prefix, value] of payloads) {
        if (path.startsWith(prefix)) {
          if (value instanceof Error) throw value
          return value
        }
      }
      throw new Error(`unexpected ${path}`)
    },
  }
}

test('需求详情渲染描述与子任务表，消毒后不出现 script', async () => {
  const dom = createDom()
  const bridge = fakeBridge([
    [
      '/item-detail?type=3&id=100',
      {
        item: {
          id: '100',
          type: 3,
          code: 'R100',
          title: '需求示例',
          status: '进行中',
          priority: 'P1',
          assignee: '张三',
          description: '<p>正文<strong>加粗</strong></p><script>alert(1)</script>',
          attachments: [{ name: '原型.fig', url: 'https://ok.test/a.fig' }],
        },
        children: [
          {
            id: '201',
            type: 4,
            code: 'T201',
            name: '子任务一',
            status: '待处理',
            assignee: '李四',
          },
        ],
        childrenError: null,
        source: 'nodeTaskDetail',
      },
    ],
  ])
  const panel = loadPanel(bridge, dom)
  await panel.open(3, '100')

  const dialog = dom.registry.get('detail-dialog')
  assert.equal(dialog.open, true)
  assert.equal(dom.registry.get('detail-title').textContent, 'R100 需求示例')
  assert.match(dom.registry.get('detail-meta').textContent, /编号 R100/)
  assert.match(dom.registry.get('detail-meta').textContent, /负责人 张三/)

  const desc = dom.registry.get('detail-desc')
  assert.equal(desc.textContent.includes('alert(1)'), false)
  assert.deepEqual(elementTags(desc), ['p', 'strong'])
  assert.equal(desc.textContent, '正文加粗')

  const children = dom.registry.get('detail-children')
  assert.match(children.textContent, /已拆分子任务（1）/)
  assert.match(children.textContent, /T201.*子任务一.*待处理.*李四/)
  assert.match(dom.registry.get('detail-attachments').textContent, /原型\.fig/)
  assert.equal(dom.registry.get('detail-link').getAttribute('href'), null)
  assert.equal(dom.registry.get('detail-refresh').disabled, false)
})

test('需求没有子任务时显示空态文案，任务详情不渲染空表', async () => {
  const dom = createDom()
  const bridge = fakeBridge([
    [
      '/item-detail?type=3&id=101',
      {
        item: { id: '101', type: 3, code: 'R101', title: '空需求', description: '' },
        children: [],
        childrenError: null,
      },
    ],
    [
      '/item-detail?type=4&id=201',
      {
        item: {
          id: '201',
          type: 4,
          code: 'T201',
          title: '任务',
          storyId: '101',
          storyCode: 'R101',
          storyName: '空需求',
        },
        children: [],
        childrenError: null,
      },
    ],
  ])
  const panel = loadPanel(bridge, dom)
  await panel.open(3, '101')
  assert.equal(dom.registry.get('detail-children').textContent, '暂无已拆分的子任务')
  assert.ok(dom.registry.get('detail-desc').textContent.includes('平台未填写描述'))

  await panel.open(4, '201')
  assert.equal(dom.registry.get('detail-children').textContent, '')
  assert.equal(dom.registry.get('detail-parent').textContent, '父需求 R101 空需求')
})

test('缓存生效，force 刷新才重新请求', async () => {
  const dom = createDom()
  const payload = { item: { id: '102', type: 4, code: 'T102', title: '任务' }, children: [] }
  const bridge = fakeBridge([['/item-detail?type=4&id=102', payload]])
  const panel = loadPanel(bridge, dom)
  await panel.open(4, '102')
  await panel.open(4, '102')
  assert.equal(bridge.calls.length, 1)
  await panel.open(4, '102', { force: true })
  assert.equal(bridge.calls.length, 2)
  assert.match(bridge.calls[1], /refresh=1/)
})

test('401 / 404 / 未知错误给出可重试文案而不是抛异常', async () => {
  const dom = createDom()
  const unauthorized = Object.assign(new Error('unauthorized'), { status: 401 })
  const missing = Object.assign(new Error('missing'), { status: 404 })
  const broken = new Error('socket hang up')
  const bridge = fakeBridge([
    ['/item-detail?type=4&id=301', unauthorized],
    ['/item-detail?type=4&id=302', missing],
    ['/item-detail?type=4&id=303', broken],
  ])
  const panel = loadPanel(bridge, dom)

  await panel.open(4, '301')
  assert.equal(dom.registry.get('detail-title').textContent, '详情加载失败')
  assert.match(dom.registry.get('detail-error').textContent, /平台会话已失效/)

  await panel.open(4, '302')
  assert.match(dom.registry.get('detail-error').textContent, /平台任务不存在或已删除/)

  await panel.open(4, '303')
  assert.equal(dom.registry.get('detail-error').textContent, 'socket hang up')
  assert.equal(dom.registry.get('detail-error').hidden, false)

  await panel.open(4, '301')
  assert.equal(dom.registry.get('detail-dialog').open, true)
})

test('详情页展示 Trellis 关联并支持解除', async () => {
  const dom = createDom()
  const calls = []
  let deleted = null
  const bridge = {
    calls,
    async get(path) {
      calls.push(path)
      return {
        item: { id: '10001', type: 4, code: 'T10001', title: '列表页重构' },
        trellisTasks: [
          {
            taskKey: 'repo::12-03-witops-manual-link',
            relativeDir: '12-03-witops-manual-link',
            status: 'in_progress',
            assignee: 'bob',
            archived: false,
          },
        ],
      }
    },
    async delete(path, body) {
      deleted = { path, body }
      return { ok: true, removed: true }
    },
  }
  const panel = loadPanel(bridge, dom)
  await panel.open(4, '10001')

  const trellis = dom.registry.get('detail-trellis')
  assert.match(trellis.textContent, /Trellis 关联（1）/)
  assert.match(trellis.textContent, /12-03-witops-manual-link/)
  assert.match(trellis.textContent, /解除关联/)

  const findButton = (node) => {
    if (node.tag === 'button' && node.textContent === '解除关联') return node
    for (const child of node.children ?? []) {
      const found = findButton(child)
      if (found) return found
    }
    return null
  }
  const unlink = findButton(trellis)
  assert.ok(unlink)
  unlink.click()
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.equal(deleted.path, '/link')
  assert.equal(deleted.body.type, 4)
  assert.equal(deleted.body.id, '10001')
  assert.equal(deleted.body.taskKey, 'repo::12-03-witops-manual-link')
  assert.ok(calls.filter((path) => path.startsWith('/item-detail')).length >= 2)
})
