function summaryGrid(rows) {
  const grid = document.createElement('dl')
  grid.className = 'summary-grid'
  for (const [label, value] of rows) {
    if (!value) continue
    const dt = document.createElement('dt')
    dt.textContent = label
    const dd = document.createElement('dd')
    dd.textContent = String(value)
    grid.append(dt, dd)
  }
  return grid
}

function setPreviewActionable(results) {
  const dialog = byId('preview-dialog')
  const ok = dialog?.dialog?.querySelector('.tb-dialog-footer .tb-btn:last-child')
  if (!ok) return
  const actionable = Array.isArray(results) && results.some((result) => result.status === 'ready')
  ok.style.display = actionable ? '' : 'none'
  ok.disabled = !actionable
}

function openPreviewDialog() {
  const dialog = byId('preview-dialog')
  if (dialog && !dialog.open) dialog.showModal()
}

function closePreviewDialog() {
  const dialog = byId('preview-dialog')
  if (dialog?.open) dialog.close()
}

function previewChildrenList(children) {
  const wrap = document.createElement('div')
  wrap.className = 'preview-children'
  const title = document.createElement('div')
  title.className = 'preview-subtitle'
  title.textContent = `需求下已拆分子任务（${children.length}）`
  wrap.append(title)
  const list = document.createElement('ul')
  list.className = 'children-list'
  for (const child of children) {
    const item = document.createElement('li')
    const code = child.code ? `${child.code} · ` : ''
    item.textContent = `${code}${child.title || '未命名'}${child.assignee ? ` · ${child.assignee}` : ''}`
    list.append(item)
  }
  wrap.append(list)
  return wrap
}

function renderPreviewBody(results) {
  const root = byId('preview-body')
  root.replaceChildren()
  if (!results.length) {
    root.append(span('tb-muted tb-small', '没有可预览的内容'))
    return
  }
  for (const result of results) {
    const section = document.createElement('section')
    section.className = 'preview-item'
    const head = document.createElement('div')
    head.className = 'preview-head'
    const meta = KIND_META[result.kind] ?? null
    head.append(
      span(
        `kind kind-${meta?.cls ?? 'task'}`,
        result.draft?.typeName || meta?.label || `类型 ${result.type}`,
      ),
    )
    head.append(span('code', result.businessId || ''))
    head.append(span(`preview-status status-${result.status}`, result.status))
    section.append(head)

    if (result.status === 'loading') {
      section.append(span('tb-muted tb-small', '正在读取任务内容…'))
      root.append(section)
      continue
    }
    if (result.status === 'failed') {
      section.append(span('preview-error', result.reason || '预览失败'))
      root.append(section)
      continue
    }
    if (result.status === 'duplicated') {
      const fallback =
        result.draft?.sourceName && result.draft.sourceName !== 'task.md'
          ? `（无 task.md，展示 ${result.draft.sourceName}）`
          : ''
      section.append(
        span('preview-notice', `已存在 Trellis 任务：${result.taskKey || '—'}${fallback}`),
      )
      // 已存在任务若带回了现有 task.md，继续渲染下方的摘要与原文预览。
      if (!result.draft?.taskMarkdown) {
        if (Array.isArray(result.children) && result.children.length) {
          section.append(previewChildrenList(result.children))
        }
        root.append(section)
        continue
      }
    }
    const draft = result.draft ?? {}
    section.append(
      summaryGrid([
        ['标题', draft.title],
        ['编号', draft.code],
        ['类型', draft.typeName],
        ['负责人', draft.assignee],
        ['优先级', draft.priority],
        ['截止日期', draft.dueDate],
        ['目录', draft.slug],
      ]),
    )
    if (Array.isArray(result.children) && result.children.length) {
      section.append(previewChildrenList(result.children))
    }
    if (draft.taskMarkdown) {
      const details = document.createElement('details')
      details.className = 'markdown-preview'
      details.open = true
      const summary = document.createElement('summary')
      summary.textContent = `${draft.sourceName || 'task.md'} 内容`
      const pre = document.createElement('pre')
      pre.textContent = draft.taskMarkdown
      details.append(summary, pre)
      section.append(details)
    }
    root.append(section)
  }
}

async function previewItems(items) {
  if (!items.length) return
  state.previewItems = items
  state.previewResults = []
  renderPreviewBody([{ status: 'loading', businessId: items[0]?.id, type: items[0]?.type }])
  setPreviewActionable([])
  openPreviewDialog()
  try {
    const data = await bridge.post('/dispatch/preview', {
      repositoryId: state.repositoryId || undefined,
      items: items.map((item) => ({ type: item.type, businessId: item.id })),
    })
    const results = Array.isArray(data?.results) ? data.results : []
    state.previewResults = results
    renderPreviewBody(results)
    setPreviewActionable(results)
  } catch (error) {
    renderPreviewBody([
      { status: 'failed', businessId: items[0]?.id, reason: error.message || '预览失败' },
    ])
    setPreviewActionable([])
  }
}

function openCreateDialog(items) {
  if (!items.length) return
  state.pending = items
  const single = items.length === 1 ? items[0] : null
  byId('dialog-hint').textContent = single
    ? `${single.code || single.id} · ${single.title || ''}`.slice(0, 120)
    : `将批量创建 ${items.length} 个任务`
  byId('dialog-summary').replaceChildren()
  if (single) {
    const meta = kindMeta(single)
    byId('dialog-summary').append(
      summaryGrid([
        ['类型', single.kindLabel || meta.label],
        ['编号', single.code || single.id],
        ['标题', single.title],
        ['负责人', single.assignee],
        ['平台优先级', single.priority],
        ['截止日期', single.dueDate],
      ]),
    )
  } else {
    byId('dialog-summary').append(
      summaryGrid([
        ['数量', `${items.length} 项`],
        ['编号', items.map((item) => item.code || item.id).join('、')],
      ]),
    )
  }
  byId('dialog-children-row').hidden = !single || single.type !== 3
  byId('dialog-children').checked = true
  byId('dialog-priority').value = PRIORITIES.includes(String(single?.priority || '').toUpperCase())
    ? String(single.priority).toUpperCase()
    : ''
  byId('dialog-work-type').value = single ? workTypeFromCategory(single.category) : ''
  byId('dialog-due').value = single?.dueDate || ''
  renderAssignees()
  void loadProjects()
  byId('create-dialog').showModal()
}

function closeCreateDialog() {
  byId('create-dialog').close()
  state.pending = []
}
