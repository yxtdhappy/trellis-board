function span(className, text) {
  const node = document.createElement('span')
  node.className = className
  node.textContent = text
  return node
}

function cell(className, content) {
  const node = document.createElement('td')
  if (className) node.className = className
  if (typeof content === 'string') node.textContent = content
  else node.append(content)
  return node
}

function itemKey(item) {
  return `${item.type}:${item.id}`
}

function kindMeta(item) {
  return KIND_META[item.kind] ?? { label: item.kindLabel || '任务', cls: 'task' }
}

function linkedTasks(item) {
  return Array.isArray(item.trellisTasks) ? item.trellisTasks : []
}

function dispatchable(item) {
  return Boolean(item.id) && linkedTasks(item).length === 0
}

function authLabel(auth) {
  if (!auth?.online) return '未登录'
  return auth.account ? `${auth.account} · 已登录` : '已登录'
}

function renderAuth() {
  const auth = state.auth
  byId('auth-chip').textContent = authLabel(auth)
  byId('auth-chip').dataset.state = auth?.online ? 'authenticated' : 'anonymous'
  const needsLogin = !auth?.online
  byId('login').hidden = !needsLogin
  byId('logout').hidden = Boolean(!auth?.online)
  const reconnect = byId('reconnect')
  const invalidReason = auth?.invalidReason ?? null
  if (reconnect) {
    // 只有「会话被平台吊销」才给一键重连；显式退出（logged-out）必须手输密码。
    const canReconnect = needsLogin && invalidReason && invalidReason !== 'logged-out'
    reconnect.hidden = !canReconnect
    reconnect.disabled = Boolean(auth?.renewCooldownMs > 0)
    reconnect.textContent =
      auth?.renewCooldownMs > 0
        ? `请等待 ${Math.ceil(auth.renewCooldownMs / 60000)} 分钟再重连`
        : '用统一账号重连'
  }
  const remember = byId('remember')
  if (remember) {
    remember.checked = auth?.remember === true
    remember.disabled = auth?.rememberSupported === false
  }
  if (needsLogin) {
    const invalidHint =
      invalidReason === 'logged-out'
        ? '已退出登录；如需继续使用，请重新输入账号密码。'
        : invalidReason === 'missing-credentials'
          ? '统一账号未配置 WitOps 账号密码，请先在「统一账号」面板补充。'
          : invalidReason
            ? '登录状态已失效（可能在其他页面登录过）；可用统一账号重连，会结束其他 WitOps 会话。'
            : ''
    byId('login-hint').textContent =
      invalidHint ||
      (auth?.rememberSupported === false
        ? '当前宿主未启用凭据存储；密码不会保存。'
        : auth?.remember
          ? '已保存加密密码；token 过期后会自动重登。'
          : '密码默认不落盘；勾选记住密码后由本机宿主加密保存。')
  }
}

function summarizeOutcome(result, label) {
  const summary = result?.summary ?? {}
  const childSummary = { imported: 0, duplicated: 0, skipped: 0, failed: 0 }
  for (const row of result?.results ?? []) {
    if (!row.childSummary) continue
    for (const key of Object.keys(childSummary)) {
      childSummary[key] += Number(row.childSummary[key] ?? 0)
    }
  }
  const parts = []
  if (summary.imported) parts.push(`创建 ${summary.imported}`)
  if (summary.duplicated) parts.push(`已存在 ${summary.duplicated}`)
  if (summary.skipped) parts.push(`跳过 ${summary.skipped}`)
  if (summary.failed) parts.push(`失败 ${summary.failed}`)
  if (childSummary.imported) parts.push(`子任务 ${childSummary.imported}`)
  if (childSummary.failed) parts.push(`子任务失败 ${childSummary.failed}`)
  const failures = (result?.results ?? []).filter((row) => row.status === 'failed')
  const missingAssignee = (result?.results ?? []).find(
    (row) => row.status === 'skipped' && row.reason === 'missing-assignee',
  )
  if (!failures.length) {
    return {
      notice: parts.length ? `${label}：${parts.join('，')}` : label,
      error: missingAssignee?.message || '',
    }
  }
  const first = failures[0]
  const reason = String(first.reason || '')
    .split('\n')[0]
    .slice(0, 160)
  const who = first.code || first.businessId || ''
  return {
    notice: parts.length ? `${label}：${parts.join('，')}` : label,
    error: `${who ? `${who}：` : ''}${reason}${failures.length > 1 ? `（共 ${failures.length} 个失败）` : ''}`,
  }
}

function isCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  )
}

function renderTypeChips() {
  const root = byId('type-chips')
  if (!root) return
  root.replaceChildren()
  const options = state.filterOptions.types.length
    ? state.filterOptions.types
    : TYPE_ORDER.map((type) => ({
        type,
        name: KIND_META[
          type === 3 ? 'requirement' : type === 2 ? 'bug' : type === 0 ? 'workOrder' : 'task'
        ].label,
      }))
  for (const option of options) {
    const type = Number(option.type)
    const cls = type === 3 ? 'requirement' : type === 2 ? 'bug' : type === 0 ? 'work-order' : 'task'
    const active = state.filters.types.includes(type)
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `type-chip kind-${cls}${active ? ' is-active' : ''}`
    button.textContent = option.name
    button.setAttribute('aria-pressed', String(active))
    button.addEventListener('click', () => {
      const next = new Set(state.filters.types)
      if (next.has(type)) {
        if (next.size === 1) return
        next.delete(type)
      } else next.add(type)
      state.filters.types = [...next]
      if (!next.has(2)) state.filters.categories = ''
      renderTypeChips()
      syncCategoryRow()
      void load(false)
    })
    root.append(button)
  }
}

function renderFilterOptions() {
  const options = state.filterOptions
  fillSelect('filter-priority', options.priorities, state.filters.priority, '全部')
  fillSelect('filter-status', options.statuses, state.filters.status, '全部')
  fillSelect('filter-categories', options.categories, state.filters.categories, '全部')
  renderTypeChips()
  syncCategoryRow()
}

function fillSelect(id, rows, current, allLabel) {
  const select = byId(id)
  if (!select) return
  select.replaceChildren()
  const all = document.createElement('option')
  all.value = ''
  all.textContent = allLabel
  select.append(all)
  for (const row of rows ?? []) {
    const option = document.createElement('option')
    option.value = String(row.code ?? row.type ?? row.value ?? '')
    option.textContent = String(row.name ?? row.label ?? row.code ?? '')
    option.selected = option.value === current
    select.append(option)
  }
  select.value = current
}

function syncCategoryRow() {
  const row = byId('filter-secondary')
  if (!row) return
  const active = state.filters.types.includes(2)
  row.hidden = !active
  if (active) return
  state.filters.categories = ''
  const select = byId('filter-categories')
  if (select) select.value = ''
}

let filterTimer = null
function applyFiltersSoon() {
  clearTimeout(filterTimer)
  filterTimer = setTimeout(() => {
    readFilters()
    void load(false)
  }, 350)
}

async function loadFilters(force = false) {
  try {
    const data = await bridge.get(force ? '/filters?refresh=1' : '/filters')
    state.filterOptions = {
      types: Array.isArray(data?.types) ? data.types : [],
      priorities: Array.isArray(data?.priorities) ? data.priorities : [],
      statuses: Array.isArray(data?.statuses) ? data.statuses : [],
      categories: Array.isArray(data?.categories) ? data.categories : [],
    }
  } catch {
    state.filterOptions = { types: [], priorities: [], statuses: [], categories: [] }
  }
  renderFilterOptions()
}

function mineQuery(force) {
  const params = new URLSearchParams()
  params.set('types', state.filters.types.join(','))
  for (const key of ['code', 'name', 'priority', 'status', 'categories']) {
    const value = state.filters[key].trim()
    if (value) params.set(key, value)
  }
  if (state.filters.allUsers) params.set('allUsers', '1')
  if (force) params.set('refresh', '1')
  return `/mine?${params.toString()}`
}

function storyCell(item) {
  const linked = linkedTasks(item)[0] ?? null
  const code = item.storyCode || linked?.storyCode || ''
  const name = item.storyName || linked?.storyName || ''
  const storyId = item.storyId || linked?.storyId || ''
  const node = cell('story', '')
  if (!code && !name && !storyId) {
    node.textContent = '—'
    return node
  }
  const label = code || '需求'
  if (!storyId || !detailDialog) {
    // 拿不到需求 ID 时退化成纯文本，不再提供跳浏览器 WitOps 的链接。
    node.append(span('story-name is-plain', label))
  } else {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'linklike story-link'
    button.textContent = label
    button.title = name ? `查看需求 ${label} ${name}` : '查看需求详情'
    button.addEventListener('click', () => openStoryDetail(item, linked))
    node.append(button)
  }
  if (name) {
    const sub = span('story-name', name)
    sub.title = name
    node.append(sub)
  }
  return node
}

function metaLine(item) {
  const parts = [item.category, item.module, item.iteration].filter(Boolean)
  return parts.length ? parts.join(' · ') : ''
}

function priorityChip(priority) {
  const value = String(priority || '').toUpperCase()
  if (!PRIORITIES.includes(value)) return span('priority', priority || '—')
  return span(`priority priority-${value.toLowerCase()}`, value)
}
