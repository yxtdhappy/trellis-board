async function loadProjects() {
  try {
    const data = await bridge.get('/projects')
    state.projects = Array.isArray(data?.projects) ? data.projects : []
    state.repositoryId =
      state.repositoryId || data?.defaultRepositoryId || state.projects[0]?.repositoryId || ''
  } catch {
    state.projects = []
  }
  renderProjects()
}

function currentProject() {
  return state.projects.find((project) => project.repositoryId === state.repositoryId) ?? null
}

function renderProjects() {
  const select = byId('dialog-project')
  if (!select) return
  select.replaceChildren()
  const current = state.repositoryId || state.projects[0]?.repositoryId || ''
  for (const project of state.projects) {
    const option = document.createElement('option')
    option.value = project.repositoryId
    option.textContent = project.name || project.repositoryId
    option.selected = project.repositoryId === current
    select.append(option)
  }
  state.repositoryId = select.value || current
  renderBranches()
  void loadDevelopers(state.repositoryId)
}

async function loadDevelopers(repositoryId) {
  const target = repositoryId || state.repositoryId || ''
  try {
    const query = target ? `?repositoryId=${encodeURIComponent(target)}` : ''
    const data = await bridge.get(`/developers${query}`)
    state.developersInfo = {
      repositoryId: data?.repositoryId || target,
      currentDeveloper: data?.currentDeveloper || null,
      developers: Array.isArray(data?.developers) ? data.developers : [],
      bindings: data?.bindings && typeof data.bindings === 'object' ? data.bindings : {},
      defaultAssignee: data?.defaultAssignee || null,
      witopsUserId: data?.witopsUserId || null,
    }
  } catch {
    state.developersInfo = {
      repositoryId: target,
      currentDeveloper: null,
      developers: [],
      bindings: {},
      defaultAssignee: null,
      witopsUserId: null,
    }
  }
  renderAssignees()
}

function renderAssignees() {
  const select = byId('dialog-assignee')
  if (!select) return
  const info = state.developersInfo || {}
  const list = Array.isArray(info.developers) ? info.developers : []
  const single = state.pending.length === 1 ? state.pending[0] : null
  const singleWitopsId = single?.assignedToUserId ? String(single.assignedToUserId) : ''
  const boundAssignee = singleWitopsId ? info.bindings?.[singleWitopsId] : ''
  const autoAssignee =
    boundAssignee ||
    (info.witopsUserId && singleWitopsId && String(info.witopsUserId) === singleWitopsId
      ? info.defaultAssignee
      : !singleWitopsId
        ? info.defaultAssignee
        : '') ||
    info.defaultAssignee ||
    ''

  select.replaceChildren()
  const autoOption = document.createElement('option')
  autoOption.value = ''
  autoOption.textContent = autoAssignee
    ? `自动匹配（${autoAssignee}）`
    : '自动匹配（当前用户 / 同名 / 映射）'
  select.append(autoOption)

  for (const dev of list) {
    const option = document.createElement('option')
    option.value = dev
    option.textContent = dev === info.currentDeveloper ? `${dev}（当前 .developer）` : dev
    select.append(option)
  }

  const preferred = boundAssignee || autoAssignee || ''
  select.value = preferred && list.includes(preferred) ? preferred : ''
}

function renderBranches() {
  const select = byId('dialog-branch')
  if (!select) return
  const project = currentProject()
  const branches = Array.isArray(project?.branches) ? project.branches : []
  const current = project?.branch || branches[0] || ''
  select.replaceChildren()
  const fallback = document.createElement('option')
  fallback.value = ''
  fallback.textContent = branches.length ? '不指定（自动判断）' : '未发现本地分支'
  select.append(fallback)
  for (const branch of branches) {
    const option = document.createElement('option')
    option.value = branch
    option.textContent = branch
    select.append(option)
  }
  select.value = current
  select.disabled = branches.length === 0
}
