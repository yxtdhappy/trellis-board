on('refresh', 'click', () => void load(true))
on('filter-reset', 'click', () => {
  state.filters = {
    types: [0, 2, 3, 4],
    code: '',
    name: '',
    priority: '',
    status: '',
    categories: '',
    allUsers: false,
  }
  byId('filter-code').value = ''
  byId('filter-name').value = ''
  byId('filter-all-users').checked = false
  renderFilterOptions()
  void load(false)
})
for (const id of ['filter-code', 'filter-name']) {
  on(id, 'input', applyFiltersSoon)
  on(id, 'keydown', (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    clearTimeout(filterTimer)
    readFilters()
    void load(false)
  })
}
for (const id of ['filter-priority', 'filter-status', 'filter-categories', 'filter-all-users']) {
  on(id, 'change', () => {
    readFilters()
    void load(false)
  })
}
on('logout', 'click', async () => {
  try {
    state.auth = (await bridge.delete('/session')) ?? { online: false }
    state.notice = '已退出登录'
  } catch (error) {
    state.error = error.message || '退出失败'
  }
  render()
})
on('select-all', 'change', (event) => {
  if (event.target.checked) {
    for (const item of state.items) if (dispatchable(item)) state.selected.add(itemKey(item))
  } else {
    state.selected.clear()
  }
  render()
})
on('dispatch-selected', 'click', () => {
  const items = state.items.filter(
    (item) => dispatchable(item) && state.selected.has(itemKey(item)),
  )
  openCreateDialog(items)
})
on('dialog-project', 'change', () => {
  state.repositoryId = byId('dialog-project').value
  renderBranches()
  void loadDevelopers(state.repositoryId)
})
on('dialog-preview', 'click', () => void previewItems(state.pending))

byId('preview-dialog').addEventListener('ok', () => {
  const readyIds = new Set(
    (state.previewResults || [])
      .filter((result) => result.status === 'ready')
      .map((result) => String(result.businessId)),
  )
  const items = state.previewItems.filter((item) => readyIds.has(String(item.id)))
  closePreviewDialog()
  if (items.length) openCreateDialog(items)
})

byId('create-dialog').addEventListener('ok', async () => {
  const items = state.pending.slice()
  if (!items.length) return
  const dueDate = byId('dialog-due').value.trim()
  if (dueDate && !isCalendarDate(dueDate)) {
    state.error = '截止日期格式应为 YYYY-MM-DD'
    byId('dialog-due').focus()
    render()
    return
  }
  const repositoryId = byId('dialog-project').value
  const baseBranch = byId('dialog-branch').value.trim()
  const priority = byId('dialog-priority').value
  const workType = byId('dialog-work-type').value
  if (!workType) {
    state.error = '请选择任务类型'
    byId('dialog-work-type').focus()
    render()
    return
  }
  const assignee = byId('dialog-assignee')?.value.trim() || ''
  const rememberBinding = byId('dialog-remember-assignee')?.checked === true
  const includeChildren = byId('dialog-children').checked
  const childrenHint = items.some((item) => item.type === 3) && includeChildren
  const ok = await confirm({
    title: '确认创建任务',
    message: `将创建 ${items.length} 个 Trellis 任务${assignee ? `，负责人 ${assignee}` : ''}${
      baseBranch ? `，基于分支 ${baseBranch}` : ''
    }${childrenHint ? '，并创建需求下已拆分的子任务' : ''}。确认继续？`,
    okText: '确认创建',
  })
  if (!ok) return
  state.error = ''
  closeCreateDialog()
  void dispatchItems(items, {
    repositoryId,
    baseBranch,
    priority,
    dueDate,
    workType,
    assignee,
    rememberBinding,
    includeChildren,
  })
})

function readFilters() {
  state.filters.code = byId('filter-code').value.trim()
  state.filters.name = byId('filter-name').value.trim()
  state.filters.priority = byId('filter-priority').value
  state.filters.status = byId('filter-status').value
  state.filters.categories = byId('filter-categories').value
  state.filters.allUsers = byId('filter-all-users').checked
}

on('sync', 'click', async () => {
  if (state.busy) return
  state.busy = true
  state.error = ''
  state.notice = ''
  render()
  let notice = ''
  let errorText = ''
  try {
    const result = await bridge.post('/sync', { size: 20 })
    const outcome = summarizeOutcome(result, '同步完成')
    notice = outcome.notice
    errorText = outcome.error
  } catch (error) {
    errorText = error.message || '同步失败'
  } finally {
    state.busy = false
    await load(true)
    state.notice = notice
    state.error = errorText
    render()
  }
})
on('reconnect', 'click', async () => {
  if (state.busy) return
  state.busy = true
  state.error = ''
  state.notice = ''
  render()
  try {
    const result = await bridge.post('/session', { auto: true })
    state.auth = result ?? { online: true }
    state.notice = '已用统一账号重连'
    await credentialsWidget?.refresh()
  } catch (error) {
    state.error = error.message || '重连失败'
    try {
      state.auth = await bridge.get('/session')
    } catch {
      // 保留旧状态，稍后重试可刷新。
    }
  } finally {
    state.busy = false
    await load(false)
  }
})

on('login', 'submit', async (event) => {
  event.preventDefault()
  if (state.busy) return
  state.busy = true
  state.error = ''
  state.notice = ''
  render()
  try {
    const result = await bridge.post('/session', {
      account: byId('account').value.trim(),
      password: byId('password').value,
      remember: byId('remember').checked,
    })
    state.auth = result ?? { online: true }
    byId('password').value = ''
    state.notice = '登录成功'
    await credentialsWidget?.refresh()
  } catch (error) {
    state.error = error.message || '登录失败'
  } finally {
    state.busy = false
    await load(false)
  }
})
