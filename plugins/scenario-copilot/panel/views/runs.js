function renderRuns() {
  const list = $('runs')
  list.replaceChildren()
  if (!state.runs.length) {
    list.append(el('li', { className: 'empty', textContent: '还没有运行记录' }))
    return
  }
  for (const run of state.runs) {
    const item = el(
      'li',
      {
        className: `run${run.id === state.selected ? ' active' : ''}`,
        dataset: { id: run.id },
        tabindex: '0',
      },
      [
        el('div', { className: 'run-title', textContent: run.outline }),
        el('div', { className: 'run-meta' }, [
          el('span', { className: statusClass(run.status), textContent: statusText(run.status) }),
          el('span', {
            className: 'tb-chip',
            textContent: run.paused ? `停在 ${run.stage}` : run.stage || 'execute',
          }),
          el('span', {
            textContent: `${formatTime(run.startedAt)} · ${formatDuration(run.durationMs)}`,
          }),
        ]),
      ],
    )
    item.addEventListener('click', () => selectRun(run.id))
    item.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') selectRun(run.id)
    })
    list.append(item)
  }
}

async function loadRuns() {
  const data = await bridge.get('/history')
  state.runs = data.runs || []
  renderRuns()
}

async function selectRun(id) {
  state.selected = id
  renderRuns()
  await loadRun(id)
  startPolling()
}

async function loadRun(id) {
  try {
    const data = await bridge.get(`/run?id=${encodeURIComponent(id)}`)
    const run = data.run
    renderDetail(run)
    $('status-pill').textContent = statusText(run.status)
    $('status-pill').className = statusClass(run.status)
  } catch (error) {
    setHint(error.message)
  }
}

function renderDetail(run) {
  $('detail-title').textContent = run.outline
  const meta = $('detail-meta')
  meta.replaceChildren()
  const rows = [
    ['任务', run.taskTitle || run.taskKey || '-'],
    ['测试版本', run.testVersion || '-'],
    ['状态', statusText(run.status)],
    ['阶段', run.paused ? `${run.stage}（已暂停，可继续下一阶段）` : run.stage || 'execute'],
    ['续跑', run.resumed ? '是（复用上次脚本）' : '否'],
    ['覆盖率', run.coveragePassed ? '通过' : '未通过'],
    ['地址', run.targetUrl],
    ['开始', formatTime(run.startedAt)],
    ['耗时', formatDuration(run.durationMs)],
    ['模式', run.noRun ? '仅生成/校验' : '生成 + 执行'],
    ['脚本', run.scriptPath || '-'],
  ]
  for (const [label, value] of rows) {
    meta.append(
      el('div', {}, [
        el('span', { textContent: `${label}：` }),
        el('code', { textContent: String(value) }),
      ]),
    )
  }
  if (run.error) meta.append(el('div', { textContent: `错误：${run.error}` }))
  if (run.statePath) {
    meta.append(
      el('div', {}, [
        el('span', { textContent: '状态文件：' }),
        el('code', { textContent: run.statePath }),
      ]),
    )
  }

  const failedBox = $('failed-tests')
  failedBox.replaceChildren()
  const failed = Array.isArray(run.failedTests) ? run.failedTests : []
  failedBox.hidden = failed.length === 0
  if (failed.length) {
    failedBox.append(
      el('div', { className: 'failed-title', textContent: `失败用例（${failed.length}）` }),
    )
    for (const title of failed) {
      failedBox.append(el('div', { className: 'failed-item', textContent: title }))
    }
  }

  const running = run.status === 'running'
  $('resume-next').hidden = !run.paused || running
  $('retry-failed').hidden = failed.length === 0 || running
  $('regenerate').hidden = running
  const logs = $('logs')
  const atBottom = logs.scrollTop + logs.clientHeight >= logs.scrollHeight - 40
  logs.textContent = run.logs || '（暂无输出）'
  if (atBottom) logs.scrollTop = logs.scrollHeight
  $('cancel').hidden = run.status !== 'running'
}

function startPolling() {
  if (state.timer) clearInterval(state.timer)
  state.timer = setInterval(async () => {
    const current = state.runs.find((run) => run.id === state.selected)
    if (!current || current.status !== 'running') {
      clearInterval(state.timer)
      state.timer = null
      await loadRuns()
      return
    }
    await loadRun(current.id).catch(() => {})
    await loadRuns().catch(() => {})
  }, 2500)
}

$('start').addEventListener('click', async () => {
  const button = $('start')
  button.disabled = true
  setHint('正在启动 scenario-copilot…', 'muted')
  try {
    const result = await bridge.post('/runs', {
      taskKey: $('task').value,
      outline: $('outline').value,
      stage: $('stage').value,
      targetUrl: $('target').value,
      username: $('username').value,
      password: $('password').value,
      orgName: $('org').value,
      noRun: $('no-run').checked,
    })
    state.selected = result.run.id
    await loadRuns()
    await loadRun(result.run.id)
    startPolling()
    setHint(result.noRun ? '已启动：仅生成与覆盖率校验' : '已启动：生成并执行浏览器用例', 'muted')
  } catch (error) {
    setHint(error.message)
  } finally {
    button.disabled = false
  }
})

$('refresh').addEventListener('click', () => {
  void loadRuns()
  if (state.selected) void loadRun(state.selected)
})

$('task').addEventListener('change', () => applyTask($('task').value))

$('cancel').addEventListener('click', async () => {
  if (!state.selected) return
  try {
    await bridge.post('/cancel', { id: state.selected })
    await loadRun(state.selected)
  } catch (error) {
    setHint(error.message)
  }
})
