async function load(force) {
  if (state.loading) {
    state.pendingReload =
      state.pendingReload === null ? Boolean(force) : state.pendingReload || Boolean(force)
    return
  }
  state.loading = true
  state.error = ''
  render()
  try {
    state.auth = await bridge.get('/session')
    if (force) await bridge.post('/refresh', {})
    const data = await bridge.get(mineQuery(force))
    state.items = Array.isArray(data?.items) ? data.items : []
    state.userId = data?.userId ?? null
    state.fetchedAt = data?.fetchedAt ?? null
    if (!state.projects.length) await loadProjects()
    const keys = new Set(state.items.filter(dispatchable).map(itemKey))
    state.selected = new Set([...state.selected].filter((key) => keys.has(key)))
  } catch (error) {
    state.error = error.message || '加载失败'
  } finally {
    state.loading = false
    const again = state.pendingReload
    state.pendingReload = null
    render()
    if (again !== null) void load(again)
  }
}

async function dispatchItems(items, options = {}) {
  if (state.busy || !items.length) return
  state.busy = true
  state.error = ''
  state.notice = ''
  render()
  let notice = ''
  let errorText = ''
  try {
    const payload = {
      repositoryId: options.repositoryId || state.repositoryId || undefined,
      baseBranch: options.baseBranch || undefined,
      priority: options.priority || undefined,
      workType: options.workType || undefined,
      assignee: options.assignee || undefined,
      rememberBinding: options.rememberBinding === true,
      includeChildren: options.includeChildren !== false,
      items: items.map((item) => ({
        type: item.type,
        businessId: item.id,
        dueDate: options.dueDate || undefined,
        includeChildren: options.includeChildren !== false,
      })),
    }
    const result = await bridge.post('/dispatch', payload)
    const outcome = summarizeOutcome(result, '创建完成')
    notice = outcome.notice
    errorText = outcome.error
    state.selected.clear()
  } catch (error) {
    errorText = error.message || '创建失败'
  } finally {
    state.busy = false
    await load(true)
    state.notice = notice
    state.error = errorText
    render()
  }
}
