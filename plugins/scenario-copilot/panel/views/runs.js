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
    [
      '脚本质量',
      run.placeholderSteps
        ? `占位步骤 ${run.placeholderSteps} 个、断言 ${run.assertionCount} 条（空壳用例 ${run.hollowCases.length} 个）`
        : `占位步骤 0 个、断言 ${run.assertionCount} 条`,
    ],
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
  if (run.hollowCases?.length) {
    meta.append(
      el('div', {
        className: 'case-warning',
        textContent: `以下用例没有任何可执行代码，执行时必然通过：${run.hollowCases
          .map((item) => item.title || item.caseId)
          .join('、')}`,
      }),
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
  const cases = Array.isArray(run.caseResults) ? run.caseResults : []
  failedBox.hidden = failed.length === 0 && cases.length === 0
  if (cases.length) {
    const passed = cases.filter((item) => item.status === 'passed').length
    const failedCases = cases.filter((item) => item.status === 'failed').length
    failedBox.append(
      el('div', {
        className: 'failed-title',
        textContent: `用例结果（${passed} 通过 / ${failedCases} 失败 / 共 ${cases.length}）`,
      }),
    )
    cases.forEach((item, index) => {
      const row = el('div', { className: `case-row case-${item.status}` })
      row.append(el('span', { className: 'case-status', textContent: CASE_STATUS[item.status] || item.status }))
      row.append(el('span', { className: 'case-title', textContent: item.title }))
      if (item.status === 'failed' && run.status !== 'running') {
        const caseIndex = caseIndexFromTitle(item.title, index + 1)
        const button = el('button', {
          className: 'tb-btn tb-btn-ghost tb-btn-sm',
          type: 'button',
          textContent: '重跑此用例',
        })
        button.addEventListener('click', () => void rerunCase(run.id, caseIndex))
        row.append(button)
      }
      failedBox.append(row)
    })
  } else if (failed.length) {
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

const CASE_STATUS = { passed: '通过', failed: '失败', skipped: '跳过', unknown: '未知' }

/** Playwright 标题形如 `x.spec.ts › 用例 3：名称`，取其中的大纲用例编号用于单用例重跑。 */
function caseIndexFromTitle(title, fallback) {
  const match = /用例\s*(\d+)/.exec(String(title || ''))
  const value = match ? Number(match[1]) : 0
  return Number.isInteger(value) && value > 0 ? value : fallback
}

async function rerunCase(runId, caseIndex) {
  setHint(`正在重跑用例 ${caseIndex}…`, 'muted')
  try {
    const result = await bridge.post('/runs/resume', {
      id: runId,
      action: 'cases',
      caseIndexes: [caseIndex],
    })
    state.selected = result.run.id
    setHint(`已下发用例 ${caseIndex} 的重跑`, 'muted')
    await loadRuns()
    startPolling()
  } catch (error) {
    setHint(error.message)
  }
}
