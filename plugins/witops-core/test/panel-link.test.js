import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

class FakeNode {
  constructor(tag) {
    this.tag = tag
    this.children = []
    this.listeners = {}
    this.dataset = {}
    this.className = ''
    this.disabled = false
    this.hidden = false
    this.open = false
    this.value = ''
    this.checked = false
    this._text = ''
    this.classList = {
      add: (...names) => {
        const current = new Set(String(this.className).split(/\s+/).filter(Boolean))
        for (const name of names) current.add(name)
        this.className = [...current].join(' ')
      },
      contains: (name) => String(this.className).split(/\s+/).includes(name),
    }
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
    if (this.tag === 'select' && child.tag === 'option' && child.selected) this.value = child.value
    return child
  }

  append(...nodes) {
    for (const node of nodes) this.appendChild(node)
  }

  replaceChildren(...nodes) {
    this.children = []
    this._text = ''
    this.value = ''
    this.append(...nodes)
  }

  addEventListener(type, handler) {
    this.listeners[type] = [...(this.listeners[type] ?? []), handler]
  }

  dispatchEvent(event) {
    for (const handler of this.listeners[event.type] ?? []) handler(event)
  }

  showModal() {
    this.open = true
  }

  close(value) {
    this.open = false
    this.returnValue = value
    this.dispatchEvent({ type: 'close' })
  }

  click() {
    if (this.disabled) return
    this.dispatchEvent({ type: 'click' })
  }
}

function makeDom() {
  const registry = new Map()
  for (const id of [
    'link-dialog',
    'link-project',
    'link-search',
    'link-archived',
    'link-hint',
    'link-list',
  ]) {
    registry.set(id, new FakeNode(id === 'link-dialog' ? 'dialog' : 'div'))
  }
  registry.get('link-dialog').tag = 'dialog'
  registry.get('link-project').tag = 'select'
  return {
    registry,
    document: {
      getElementById: (id) => registry.get(id) ?? null,
      createElement: (tag) => new FakeNode(tag),
    },
  }
}

function loadDialog(bridge, dom) {
  const sandbox = { document: dom.document, console, setTimeout, clearTimeout, URLSearchParams }
  sandbox.window = sandbox
  vm.createContext(sandbox)
  const source = fs.readFileSync(new URL('../panel/dialogs/link.js', import.meta.url), 'utf8')
  vm.runInContext(source, sandbox)
  return sandbox.WitopsLinkDialog.create({ bridge })
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

test('关联弹窗：加载任务、禁用已占用任务、提交 POST /link', async () => {
  const dom = makeDom()
  const requests = []
  const posted = []
  const bridge = {
    async get(path) {
      requests.push(path)
      if (path === '/projects') {
        return { projects: [{ repositoryId: 'repo', name: 'Repo' }], defaultRepositoryId: 'repo' }
      }
      return {
        items: [
          {
            taskKey: 'repo::12-01-free',
            relativeDir: '12-01-free',
            title: '空闲任务',
            status: 'planning',
            archived: false,
            witops: null,
          },
          {
            taskKey: 'repo::archive/2026-09/12-01-old',
            relativeDir: 'archive/2026-09/12-01-old',
            title: '归档任务',
            status: 'done',
            archived: true,
            witops: null,
          },
          {
            taskKey: 'repo::12-01-busy',
            relativeDir: '12-01-busy',
            title: '已占用任务',
            status: 'planning',
            archived: false,
            witops: { code: 'T10001', businessId: '10001' },
          },
        ],
        total: 3,
      }
    },
    async post(path, body) {
      posted.push({ path, body })
      return { ok: true, syncStatus: 'mirrored', link: { taskKey: body.taskKey } }
    },
  }

  const dialog = loadDialog(bridge, dom)
  let done = null
  await dialog.open({ type: 4, id: '10001', title: '列表页重构' }, (result, task) => {
    done = { result, task }
  })
  await flush()

  assert.ok(requests.some((path) => path.startsWith('/trellis-tasks?')))
  const list = dom.registry.get('link-list')
  assert.equal(list.children.length, 3)
  const busy = list.children.find((row) => row.dataset.taskKey === 'repo::12-01-busy')
  assert.equal(busy.disabled, true)
  const archived = list.children.find(
    (row) => row.dataset.taskKey === 'repo::archive/2026-09/12-01-old',
  )
  assert.equal(archived.disabled, false)

  const free = list.children.find((row) => row.dataset.taskKey === 'repo::12-01-free')
  free.click()
  const selected = dom.registry
    .get('link-list')
    .children.find((row) => row.dataset.taskKey === 'repo::12-01-free')
  assert.equal(selected.className.includes('is-selected'), true)

  dom.registry.get('link-dialog').dispatchEvent({ type: 'ok' })
  await flush()

  assert.equal(posted.length, 1)
  assert.equal(posted[0].path, '/link')
  assert.deepEqual({ ...posted[0].body }, { type: 4, id: '10001', taskKey: 'repo::12-01-free' })
  assert.equal(done?.task?.taskKey, 'repo::12-01-free')
  assert.equal(dom.registry.get('link-dialog').open, false)
})

test('关联弹窗：409 冲突在弹窗内提示，不关闭', async () => {
  const dom = makeDom()
  const bridge = {
    async get(path) {
      if (path === '/projects') return { projects: [{ repositoryId: 'repo', name: 'Repo' }] }
      return {
        items: [
          {
            taskKey: 'repo::12-01-free',
            relativeDir: '12-01-free',
            title: '空闲任务',
            status: 'planning',
            archived: false,
            witops: null,
          },
        ],
      }
    },
    async post() {
      const error = new Error('任务已关联 workitem:40001')
      error.status = 409
      error.code = 'TRELLIS_TASK_OCCUPIED'
      throw error
    },
  }

  const dialog = loadDialog(bridge, dom)
  await dialog.open({ type: 4, id: '10001' })
  await flush()
  dom.registry.get('link-list').children[0].click()
  dom.registry.get('link-dialog').dispatchEvent({ type: 'ok' })
  await flush()

  assert.equal(dom.registry.get('link-dialog').open, true)
  assert.match(dom.registry.get('link-hint').textContent, /已关联其它 WitOps 工作项/)
})

test('关联弹窗：切换项目后按新项目重新加载任务', async () => {
  const dom = makeDom()
  const requests = []
  const bridge = {
    async get(path) {
      requests.push(path)
      if (path === '/projects') {
        return {
          projects: [
            { repositoryId: 'repo-a', name: 'Repo A' },
            { repositoryId: 'repo-b', name: 'Repo B' },
          ],
          defaultRepositoryId: 'repo-a',
        }
      }
      const repositoryId = new URL(path, 'http://localhost').searchParams.get('repositoryId')
      return {
        items: [
          {
            taskKey: `${repositoryId}::12-01-task`,
            relativeDir: '12-01-task',
            title: `任务 ${repositoryId}`,
            status: 'planning',
            archived: false,
            witops: null,
          },
        ],
      }
    },
  }

  const dialog = loadDialog(bridge, dom)
  await dialog.open({ type: 4, id: '10001' })
  await flush()

  const select = dom.registry.get('link-project')
  assert.equal(select.value, 'repo-a')
  assert.match(requests.at(-1), /repositoryId=repo-a/)

  select.value = 'repo-b'
  select.dispatchEvent({ type: 'change' })
  await flush()

  assert.equal(select.value, 'repo-b')
  assert.match(requests.at(-1), /repositoryId=repo-b/)
  assert.equal(dom.registry.get('link-list').children[0].dataset.taskKey, 'repo-b::12-01-task')
})
