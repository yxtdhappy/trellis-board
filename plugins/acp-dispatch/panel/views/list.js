function renderList() {
  const list = byId('runs')
  const runs = latestRuns(state.data?.runs || [])
  const activeKeys = new Set((state.data?.active || []).map((item) => item.taskKey))
  const sessions = new Map((state.data?.sessions || []).map((item) => [item.taskKey, item]))
  const tasks = new Map((state.data?.tasks || []).map((item) => [item.taskKey, item]))
  list.replaceChildren()
  if (!runs.size && !sessions.size && !tasks.size) {
    const empty = document.createElement('li')
    empty.className = 'muted'
    empty.textContent = '暂无任务'
    list.append(empty)
    return
  }
  const keys = new Set([...tasks.keys(), ...runs.keys(), ...sessions.keys()])
  for (const taskKey of keys) {
    const task = tasks.get(taskKey)
    const run = runs.get(taskKey)
    const session = sessions.get(taskKey)
    const status = activeKeys.has(taskKey) ? 'running' : run?.status || task?.status || 'idle'
    const item = document.createElement('li')
    item.className = taskKey === state.taskKey ? 'active' : ''
    const row = document.createElement('div')
    row.className = 'row'
    const title = span('title', task?.title || taskLabel(taskKey))
    const statusKind = CHIP_KIND[status]
    const statusNode = statusKind ? chip(status, statusKind) : span('tb-muted tb-small', status)
    row.append(title, statusNode)
    const sessionNode = span(
      'muted',
      session?.sessionId || run?.result?.session?.id || '未建立会话',
    )
    item.append(row, sessionNode)
    item.addEventListener('click', () => {
      state.taskKey = taskKey
      renderList()
      renderDetail()
    })
    list.append(item)
  }
}

function card(label, value, status) {
  const node = document.createElement('div')
  node.className = 'card'
  node.append(span('label', label), span(`value ${status ? `status-${status}` : ''}`, value))
  return node
}

