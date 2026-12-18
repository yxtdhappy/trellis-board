async function boot() {
  try {
    const [defaults, tasks, runs, curated] = await Promise.all([
      bridge.get('/defaults'),
      bridge.get('/tasks'),
      bridge.get('/history'),
      bridge.get('/curated').catch(() => null),
    ])
    state.defaults = defaults
    state.tasks = tasks.tasks || []
    state.runs = runs.runs || []
    $('org').value = defaults.orgName || ''
    $('no-run').checked = !defaults.hasCredentials
    $('generate-outline').hidden = !defaults.canGenerateOutline
    renderOutlines(defaults.outlines || [], '')
    renderTasks()
    renderRuns()
    if (curated) renderCurated(curated)
    else setCuratedHint('预检不可用，请检查插件配置')
    // 默认停在验收入口（Regression）：生成入口恒为实验态。
    setEntryTab(state.entry === 'generate' ? 'generate' : 'regression')
    setHint(
      defaults.hasCredentials
        ? '已配置测试账号，可直接执行浏览器用例'
        : '未配置测试账号，默认仅生成与校验',
      'muted',
    )
  } catch (error) {
    setHint(error.message)
  }
}

function renderTasks() {
  const select = $('task')
  select.replaceChildren()
  if (!state.tasks.length) {
    select.append(el('option', { value: '', textContent: '（没有可用的 Trellis 任务）' }))
    return
  }
  const preferred = state.tasks.find((task) => !task.archived) || state.tasks[0]
  for (const task of state.tasks) {
    const label = `${task.archived ? '[归档] ' : ''}${task.title}`
    const option = el('option', { value: task.taskKey, textContent: label })
    if (task.taskKey === preferred.taskKey) option.selected = true
    select.append(option)
  }
  applyTask(preferred.taskKey)
}

function selectedTask() {
  return state.tasks.find((task) => task.taskKey === $('task').value) || null
}

function applyTask(taskKey) {
  const task = state.tasks.find((candidate) => candidate.taskKey === taskKey)
  if (!task) return
  $('target').value = task.binding?.targetUrl || ''
  const outline = task.binding?.outline
  $('outline').value =
    outline && [...$('outline').options].some((option) => option.value === outline) ? outline : ''
  setHint(
    task.binding?.targetUrl ? '使用该任务已保存的测试地址' : '该任务尚未配置测试地址，请填写后下发',
    'muted',
  )
}

function renderOutlines(outlines, selected) {
  const select = $('outline')
  select.replaceChildren()
  select.append(el('option', { value: '', textContent: '未关联（由任务/需求自动解析）' }))
  for (const outline of outlines) {
    const option = el('option', { value: outline.name, textContent: outline.title })
    if (outline.name === selected) option.selected = true
    select.append(option)
  }
  if (selected) select.value = selected
}
