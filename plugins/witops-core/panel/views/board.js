function render() {
  renderAuth()
  const rows = byId('rows')
  rows.replaceChildren()
  const items = state.items
  byId('empty').hidden = items.length > 0

  for (const item of items) {
    const meta = kindMeta(item)
    const tr = document.createElement('tr')
    tr.className = `row-kind-${meta.cls}`

    const pickCell = document.createElement('td')
    pickCell.className = 'pick'
    const pickInner = document.createElement('div')
    pickInner.className = 'pick-inner'
    const dot = span(`row-dot kind-${meta.cls}`, '')
    dot.setAttribute('aria-hidden', 'true')
    pickInner.append(dot)
    if (dispatchable(item)) {
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.checked = state.selected.has(itemKey(item))
      box.dataset.key = itemKey(item)
      box.addEventListener('change', () => {
        if (box.checked) state.selected.add(itemKey(item))
        else state.selected.delete(itemKey(item))
        render()
      })
      pickInner.append(box)
    }
    pickCell.append(pickInner)
    tr.append(pickCell)

    const kindCell = document.createElement('td')
    kindCell.append(span(`kind kind-${meta.cls}`, item.kindLabel || meta.label))
    if (item.typeName && item.typeName !== (item.kindLabel || meta.label)) {
      kindCell.append(span('kind-type', item.typeName))
    }
    tr.append(kindCell)

    const codeCell = document.createElement('td')
    codeCell.className = 'code-col'
    const code = document.createElement('div')
    code.className = 'code-line'
    const codeText = item.code || item.id || '—'
    // 编号只是标识，不再重复做详情入口；一行里只有「标题」和「需求」两处可点。
    code.append(span('code', codeText))
    const line = metaLine(item)
    if (line) code.append(span('code-meta', line))
    codeCell.append(code)
    tr.append(codeCell)

    const title = document.createElement('td')
    title.className = 'title'
    title.title = item.title || ''
    if (item.id) {
      const titleButton = document.createElement('button')
      titleButton.type = 'button'
      titleButton.className = 'linklike title-button'
      titleButton.title = '查看详情'
      titleButton.append(span('title-text', item.title || '—'))
      titleButton.addEventListener('click', () => openItemDetail(item))
      title.append(titleButton)
    } else {
      const titleText = document.createElement('div')
      titleText.className = 'title-text'
      titleText.textContent = item.title || '—'
      title.append(titleText)
    }
    tr.append(title)
    tr.append(cell('', priorityChip(item.priority)))
    tr.append(cell('', item.status || '—'))
    tr.append(cell('', item.assignee || '—'))
    tr.append(cell('', item.dueDate || '—'))
    tr.append(storyCell(item))

    const trellis = document.createElement('td')
    trellis.className = 'trellis'
    if (linkedTasks(item).length) {
      const wrap = document.createElement('div')
      wrap.className = 'trellis-cell'
      for (const task of linkedTasks(item)) {
        const dir = task.taskKey.split('::')[1] || task.taskKey
        const short = dir.replace(/^\d{2}-\d{2}-/, '')
        const badge = chip(`${short} · ${task.status || 'unknown'}`)
        badge.title = `${dir} · ${task.status || 'unknown'}${task.archived ? '（已归档）' : ''}`
        if (task.archived) badge.classList.add('is-archived')
        const state = window.WitopsLinkBadge?.describe(task) ?? null
        if (state?.label) {
          badge.classList.add(state.className)
          badge.title = `${dir} · ${state.hint}`
          wrap.append(badge, chip(state.label))
          continue
        }
        wrap.append(badge)
      }
      trellis.append(wrap)
    } else {
      const linkButton = document.createElement('button')
      linkButton.type = 'button'
      linkButton.className = 'tb-btn tb-btn-ghost tb-btn-sm trellis-link'
      linkButton.textContent = '关联'
      linkButton.title = '手动关联已有的 Trellis 任务'
      linkButton.addEventListener('click', () => openLinkDialog(item))
      trellis.append(linkButton)
    }
    tr.append(trellis)

    const ops = document.createElement('td')
    ops.className = 'ops'
    const previewButton = document.createElement('button')
    previewButton.type = 'button'
    previewButton.className = 'tb-btn tb-btn-ghost tb-btn-sm'
    previewButton.textContent = '预览'
    previewButton.addEventListener('click', () => void previewItems([item]))
    ops.append(previewButton)
    if (dispatchable(item)) {
      const createButton = document.createElement('button')
      createButton.type = 'button'
      createButton.className = 'tb-btn tb-btn-sm'
      createButton.textContent = '创建'
      createButton.disabled = state.busy
      createButton.addEventListener('click', () => openCreateDialog([item]))
      ops.append(createButton)
    }
    tr.append(ops)
    rows.append(tr)
  }

  const selected = state.selected.size
  byId('selected-count').textContent = selected ? `已选 ${selected} 项` : '未选择'
  byId('dispatch-selected').disabled = state.busy || selected === 0
  byId('sync').disabled = state.busy || state.loading
  byId('refresh').disabled = state.busy || state.loading
  byId('select-all').checked =
    items.length > 0 &&
    items.filter(dispatchable).every((item) => state.selected.has(itemKey(item)))

  const meta = state.error
    ? state.error
    : `${state.items.length} 项 · 用户 ${state.userId ?? '—'} · ${state.fetchedAt || '—'}`
  byId('meta').textContent = meta
  byId('error').hidden = !state.error
  byId('error').textContent = state.error
  byId('notice').hidden = !state.notice
  byId('notice').textContent = state.notice
}
