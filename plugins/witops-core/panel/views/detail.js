/**
 * 面板内联详情弹窗（经典脚本）。
 *
 * 数据来源是本插件自己的 `GET /item-detail`（需求子任务复用 `GET /children`），
 * 因此查看详情不再需要跳到浏览器 WitOps 页面。描述按白名单消毒后逐节点构造 DOM。
 */
;(function (global) {
  const CACHE_TTL_MS = 30_000
  const KIND_LABELS = {
    requirement: '需求',
    bug: '缺陷',
    task: '任务',
    workOrder: '工单',
  }

  function create({ bridge, linkDialog = null }) {
    const doc = global.document
    const cache = new Map()
    const state = {
      current: null,
      loading: false,
      requestSeq: 0,
    }

    function byId(id) {
      return doc.getElementById(id)
    }

    function span(className, text) {
      const node = doc.createElement('span')
      if (className) node.className = className
      node.textContent = text
      return node
    }

    function dialogNode() {
      return byId('detail-dialog')
    }

    function cached(key, force) {
      if (force) return null
      const hit = cache.get(key)
      if (!hit) return null
      if (Date.now() - hit.at > CACHE_TTL_MS) {
        cache.delete(key)
        return null
      }
      return hit.value
    }

    function remember(key, value) {
      cache.set(key, { at: Date.now(), value })
      return value
    }

    function metaParts(item) {
      const kind = KIND_LABELS[item.kind] || item.kindLabel || ''
      return [
        item.code ? `编号 ${item.code}` : '',
        kind,
        item.status,
        item.priority ? `优先级 ${item.priority}` : '',
        item.assignee ? `负责人 ${item.assignee}` : '',
        item.dueDate ? `截止 ${item.dueDate}` : '',
        item.module,
        item.iteration,
        item.category,
        item.expectHour ? `预计 ${item.expectHour}h` : '',
        item.creator ? `提出人 ${item.creator}` : '',
      ].filter(Boolean)
    }

    function renderMeta(item) {
      const meta = byId('detail-meta')
      meta.replaceChildren()
      for (const part of metaParts(item)) meta.append(span('detail-meta-item', part))
      const parent = byId('detail-parent')
      parent.replaceChildren()
      if (item.type !== 3 && item.storyId && (item.storyCode || item.storyName)) {
        const button = doc.createElement('button')
        button.type = 'button'
        button.className = 'detail-linkish'
        button.textContent = `父需求 ${[item.storyCode, item.storyName].filter(Boolean).join(' ')}`
        button.addEventListener('click', () => void open(3, item.storyId))
        parent.append(button)
      }
    }

    function renderDescription(item) {
      const root = byId('detail-desc')
      root.replaceChildren()
      const sanitize = global.WitopsSanitize
      const html = String(item.description || '').trim()
      if (!html) {
        root.append(span('tb-muted tb-small', '平台未填写描述'))
        return
      }
      if (!sanitize) {
        root.append(doc.createTextNode(html))
        return
      }
      const tree = sanitize.parseSafeHtml(html)
      if (!sanitize.hasContent(tree)) {
        root.append(doc.createTextNode(html))
        return
      }
      root.append(sanitize.toFragment(doc, tree))
    }

    function renderAttachments(item) {
      const root = byId('detail-attachments')
      root.replaceChildren()
      const items = Array.isArray(item.attachments) ? item.attachments : []
      if (!items.length) return
      root.append(span('detail-section-title', `附件（${items.length}）`))
      const list = doc.createElement('ul')
      list.className = 'detail-attachment-list'
      for (const item of items) {
        const li = doc.createElement('li')
        if (item.url) {
          const link = doc.createElement('a')
          link.href = item.url
          link.target = '_blank'
          link.rel = 'noopener noreferrer'
          link.textContent = item.name
          li.append(link)
        } else {
          li.textContent = item.name
        }
        list.append(li)
      }
      root.append(list)
    }

    function renderChildren(children, error, type) {
      const root = byId('detail-children')
      root.replaceChildren()
      if (!Array.isArray(children) || !children.length) {
        if (error) root.append(span('tb-muted tb-small', `子任务加载失败：${error}`))
        // 需求没有拆分时给空态文案；其它类型不渲染这一块。
        else if (Number(type) === 3) root.append(span('tb-muted tb-small', '暂无已拆分的子任务'))
        return
      }
      root.append(span('detail-section-title', `已拆分子任务（${children.length}）`))
      const table = doc.createElement('table')
      table.className = 'tb-table detail-children-table'
      const head = doc.createElement('thead')
      const headRow = doc.createElement('tr')
      for (const label of ['编号', '标题', '状态', '负责人']) {
        const th = doc.createElement('th')
        th.textContent = label
        headRow.append(th)
      }
      head.append(headRow)
      const body = doc.createElement('tbody')
      for (const child of children) {
        const row = doc.createElement('tr')
        const codeCell = doc.createElement('td')
        const codeButton = doc.createElement('button')
        codeButton.type = 'button'
        codeButton.className = 'detail-linkish'
        codeButton.textContent = child.code || child.id || '—'
        codeButton.addEventListener('click', () => void open(child.type ?? 4, child.id))
        codeCell.append(codeButton)
        row.append(codeCell)
        // /children 归一化后标题在 name 上（面板列表用 title），两处都兜。
        for (const value of [
          child.title || child.name || '—',
          child.status || '—',
          child.assignee || '—',
        ]) {
          const cell = doc.createElement('td')
          cell.textContent = value
          row.append(cell)
        }
        body.append(row)
      }
      table.append(head, body)
      root.append(table)
    }

    function renderTrellis(item, tasks) {
      const root = byId('detail-trellis')
      if (!root) return
      root.replaceChildren()
      const list = Array.isArray(tasks) ? tasks : []
      root.append(
        span(
          'detail-section-title',
          list.length ? `Trellis 关联（${list.length}）` : 'Trellis 关联',
        ),
      )
      if (!list.length) {
        root.append(span('tb-muted tb-small', '未关联 Trellis 任务'))
        if (linkDialog && item.id) {
          const button = doc.createElement('button')
          button.type = 'button'
          button.className = 'tb-btn tb-btn-ghost tb-btn-sm detail-trellis-action'
          button.textContent = '关联 Trellis 任务'
          button.addEventListener('click', () => {
            linkDialog.open(item, () => void open(item.type ?? 4, item.id, { force: true }))
          })
          root.append(button)
        }
        return
      }
      const rows = doc.createElement('div')
      rows.className = 'detail-trellis-list'
      for (const task of list) {
        const row = doc.createElement('div')
        row.className = 'detail-trellis-row'
        const main = doc.createElement('div')
        main.className = 'detail-trellis-main'
        const title = doc.createElement('span')
        title.className = 'detail-trellis-title'
        title.textContent = task.relativeDir || String(task.taskKey).split('::')[1] || task.taskKey
        main.append(title)
        const meta = doc.createElement('span')
        meta.className = 'tb-muted tb-small'
        meta.textContent = [task.status, task.assignee, task.archived ? '已归档' : '']
          .filter(Boolean)
          .join(' · ')
        main.append(meta)
        row.append(main)
        const button = doc.createElement('button')
        button.type = 'button'
        button.className = 'tb-btn tb-btn-ghost tb-btn-sm'
        button.textContent = '解除关联'
        button.addEventListener('click', () => void unlink(item, task, button))
        row.append(button)
        rows.append(row)
      }
      root.append(rows)
      if (linkDialog && item.id) {
        const button = doc.createElement('button')
        button.type = 'button'
        button.className = 'tb-btn tb-btn-ghost tb-btn-sm detail-trellis-action'
        button.textContent = '关联其它 Trellis 任务'
        button.addEventListener('click', () => {
          linkDialog.open(item, () => void open(item.type ?? 4, item.id, { force: true }))
        })
        root.append(button)
      }
    }

    async function unlink(item, task, button) {
      if (button?.disabled) return
      if (button) button.disabled = true
      try {
        const result = await bridge.delete('/link', {
          type: Number(item.type ?? 4),
          id: String(item.id),
          taskKey: task.taskKey,
        })
        renderError('')
        await open(item.type ?? 4, item.id, { force: true })
        if (result?.externalUnbound === false) {
          renderError(`本地关联已解除，但平台解绑失败：${result.error || '可稍后重试'}`)
        }
        if (typeof global.load === 'function') void global.load(true)
      } catch (error) {
        renderError(describeError(error))
        if (button) button.disabled = false
      }
    }

    function renderError(message) {
      const error = byId('detail-error')
      error.hidden = !message
      error.textContent = message || ''
    }

    function setLoading(loading) {
      state.loading = loading
      const dialog = dialogNode()
      if (dialog) dialog.dataset.loading = loading ? '1' : '0'
      const refresh = byId('detail-refresh')
      if (refresh) refresh.disabled = loading
    }

    async function open(type, id, { force = false } = {}) {
      const dialog = dialogNode()
      if (!dialog) return
      const itemType = Number(type)
      const itemId = String(id ?? '').trim()
      if (!itemId) return
      state.current = { type: itemType, id: itemId }
      const seq = ++state.requestSeq
      byId('detail-title').textContent = '加载中…'
      byId('detail-meta').replaceChildren()
      byId('detail-parent').replaceChildren()
      byId('detail-desc').replaceChildren()
      byId('detail-children').replaceChildren()
      byId('detail-attachments').replaceChildren()
      byId('detail-trellis')?.replaceChildren()
      renderError('')
      setLoading(true)
      if (!dialog.open) dialog.showModal()

      const key = `item:${itemType}:${itemId}`
      let data = cached(key, force)
      try {
        if (!data) {
          data = remember(
            key,
            await bridge.get(
              `/item-detail?type=${itemType}&id=${encodeURIComponent(itemId)}${force ? '&refresh=1' : ''}`,
            ),
          )
        }
      } catch (error) {
        if (seq !== state.requestSeq) return
        setLoading(false)
        byId('detail-title').textContent = '详情加载失败'
        renderError(describeError(error))
        return
      }
      if (seq !== state.requestSeq) return
      const item = data?.item || {}
      byId('detail-title').textContent =
        [item.code, item.title].filter(Boolean).join(' ') || '工作项详情'
      renderMeta(item)
      renderDescription(item)
      renderAttachments(item)
      renderChildren(data?.children, data?.childrenError, item.type ?? itemType)
      renderTrellis(item, data?.trellisTasks)
      setLoading(false)
    }

    function describeError(error) {
      const status = error?.status
      if (status === 401) return '平台会话已失效，请在面板重新登录后再试'
      if (status === 403) return '无权查看该工作项'
      if (status === 404) return '平台任务不存在或已删除'
      return error?.message || '加载失败'
    }

    function refresh() {
      if (!state.current) return
      void open(state.current.type, state.current.id, { force: true })
    }

    function bind() {
      const dialog = dialogNode()
      if (!dialog) return
      byId('detail-close')?.addEventListener('click', () => dialog.close())
      byId('detail-refresh')?.addEventListener('click', refresh)
      dialog.addEventListener('cancel', () => {
        state.requestSeq += 1
      })
      dialog.addEventListener('close', () => {
        state.requestSeq += 1
        state.current = null
      })
    }

    bind()

    return { open, refresh, close: () => dialogNode()?.close() }
  }

  global.WitopsDetail = { create }
})(typeof window === 'undefined' ? globalThis : window)
