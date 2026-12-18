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
          // 门禁状态单独一个徽标：stable 与运行是否成功互不替代。
          el('span', { className: gateStateClass(run), textContent: gateStateText(run) }),
          el('span', {
            className: 'tb-chip',
            textContent: run.kind === 'curated' ? 'curated' : '生成',
          }),
          el('span', {
            className: 'tb-chip',
            textContent: run.paused ? `停在 ${run.stage}` : run.stage || 'execute',
          }),
          // heal / quarantine 只在有数据时出场；空态在详情里明说，不在列表刷「无」。
          ...(run.heal
            ? [
                el('span', {
                  className: run.heal.rejected ? 'tb-chip tb-chip-warn' : 'tb-chip',
                  textContent: `heal ${run.heal.applied}/${run.heal.skipped}/${run.heal.rejected}`,
                }),
              ]
            : []),
          ...(run.gate?.quarantine?.length
            ? [
                el('span', {
                  className: 'tb-chip tb-chip-warn',
                  textContent: `隔离 ${run.gate.quarantine.length}`,
                }),
              ]
            : []),
          ...(run.queue?.state === 'queued' || run.queue?.state === 'retrying'
            ? [
                el('span', {
                  className: 'tb-chip tb-chip-warn',
                  textContent:
                    run.queue.state === 'retrying'
                      ? `限流重试 ${run.queue.attempt}/${run.queue.maxAttempts}`
                      : `排队第 ${run.queue.position} 位`,
                }),
              ]
            : []),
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
    ['地址', run.targetUrl],
    ['开始', formatTime(run.startedAt)],
    ['耗时', formatDuration(run.durationMs)],
    ['入口', run.kind === 'curated' ? 'curated 回归（执行既有 spec）' : '生成（实验态）'],
    [
      '模式',
      run.kind === 'curated'
        ? run.noRun
          ? '仅预检（不执行）'
          : '直接执行既有 curated spec'
        : run.noRun
          ? '仅生成/校验'
          : '生成 + 执行',
    ],
    ['脚本', run.scriptPath || '-'],
  ]
  if (run.queue && ['queued', 'retrying'].includes(run.queue.state)) {
    const queue = run.queue
    rows.push([
      '队列',
      queue.state === 'retrying'
        ? `限流重试 ${queue.attempt}/${queue.maxAttempts}${
            queue.nextRetryAt ? `，${formatTime(queue.nextRetryAt)} 重试` : ''
          }`
        : `排队第 ${queue.position} 位`,
    ])
  }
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
        textContent: `以下用例没有任何可执行代码，已按失败处理：${run.hollowCases
          .map((item) => item.title || item.caseId)
          .join('、')}`,
      }),
    )
  }
  if (run.outlineWarnings?.length) {
    meta.append(
      el('div', {
        className: 'case-warning',
        textContent: `大纲一致性提示：${run.outlineWarnings.join('；')}`,
      }),
    )
  }
  const quality = renderQuality(run)
  if (quality) meta.append(quality)
  // heal / quarantine 是运行收尾的证据补充：没有数据时明确写「无」，不留空白。
  meta.append(renderHeal(run))
  const gate = renderGate(run)
  if (gate) meta.append(gate)
  meta.append(renderQuarantine(run))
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

  const running = ['running', 'queued', 'retrying'].includes(run.status)
  $('resume-next').hidden = !run.paused || running
  $('retry-failed').hidden = failed.length === 0 || running
  $('regenerate').hidden = running
  const logs = $('logs')
  const atBottom = logs.scrollTop + logs.clientHeight >= logs.scrollHeight - 40
  logs.textContent = run.logs || '（暂无输出）'
  if (atBottom) logs.scrollTop = logs.scrollHeight
  $('cancel').hidden = !['running', 'queued', 'retrying'].includes(run.status)
}

/**
 * heal（自愈）区块：只有 core 在结果行里上报 heal 时才展示统计与 patch；
 * 没上报就写「无 heal 记录」，不用 0/0/0 冒充自愈成功。
 */
function renderHeal(run) {
  const heal = run.heal || null
  const block = el('div', { className: 'quality-block' })
  block.append(
    el('div', { className: 'quality-head' }, [
      el('span', { className: 'quality-title', textContent: 'Heal（自愈）' }),
    ]),
  )
  if (!heal) {
    block.append(
      el('div', {
        className: 'quality-note',
        textContent: '无 heal 记录：本次运行没有上报自愈结果',
      }),
    )
    return block
  }
  block.append(
    qualityRow('自愈统计', `生效 ${heal.applied} / 跳过 ${heal.skipped} / 拒绝 ${heal.rejected}`),
  )
  const patches = Array.isArray(heal.patches) ? heal.patches : []
  if (!patches.length) {
    block.append(el('div', { className: 'quality-note', textContent: '本次没有 patch 记录' }))
    return block
  }
  const details = el('details', { className: 'quality-details' })
  details.append(el('summary', { textContent: `自愈 patch（${patches.length}）` }))
  for (const patch of patches) {
    details.append(
      el('div', {
        className: 'quality-row',
        textContent: `${patch.path || '（无路径）'}${patch.reason ? `：${patch.reason}` : ''}`,
      }),
    )
  }
  block.append(details)
  return block
}

/**
 * quarantine 区块：隔离清单归门禁台账（curated 失败用例），运行记录只读快照；
 * 没有隔离用例时明确写「无隔离」，不显示空列表。
 */
function renderQuarantine(run) {
  const entries = Array.isArray(run.gate?.quarantine) ? run.gate.quarantine : []
  const block = el('div', { className: 'quality-block' })
  block.append(
    el('div', { className: 'quality-head' }, [
      el('span', { className: 'quality-title', textContent: 'Quarantine（隔离用例）' }),
    ]),
  )
  if (!entries.length) {
    block.append(
      el('div', {
        className: 'quality-note',
        textContent: '无隔离用例：门禁台账里没有 quarantine 项',
      }),
    )
    return block
  }
  block.append(qualityRow('隔离用例', `${entries.length} 个`))
  const details = el('details', { className: 'quality-details' })
  details.append(el('summary', { textContent: `隔离清单（${entries.length}）` }))
  for (const entry of entries) {
    const streak = Number(entry.greenStreak) || 0
    details.append(
      el('div', {
        className: 'quality-warn',
        textContent: `${entry.case || '-'}（${entry.reason || 'failed'}${
          entry.runId ? ` · ${entry.runId}` : ''
        } · 连续绿 ${streak}）`,
      }),
    )
  }
  block.append(details)
  return block
}

const ACTIVE_STATUSES = ['running', 'queued', 'retrying']

function startPolling() {
  if (state.timer) clearInterval(state.timer)
  state.timer = setInterval(async () => {
    const current = state.runs.find((run) => run.id === state.selected)
    if (!current || !ACTIVE_STATUSES.includes(current.status)) {
      clearInterval(state.timer)
      state.timer = null
      await loadRuns()
      await refreshQueueHint()
      return
    }
    await loadRun(current.id).catch(() => {})
    await loadRuns().catch(() => {})
    await refreshQueueHint().catch(() => {})
  }, 2500)
}

/** 生成队列提示：排队位置 / 限流重试 / 并发占用。 */
async function refreshQueueHint() {
  const hint = $('queue-hint')
  if (!hint) return
  let queue
  try {
    queue = await bridge.get('/queue')
  } catch {
    hint.textContent = ''
    return
  }
  const parts = []
  const queued = (queue.queued || []).find((item) => item.kind !== 'outline')
  const retrying = (queue.retrying || [])[0]
  if (retrying) {
    parts.push(
      `限流重试 ${retrying.attempt}/${retrying.maxAttempts}，${
        retrying.nextRetryAt ? `${formatTime(retrying.nextRetryAt)} 自动重试` : '等待重试'
      }`,
    )
  } else if (queued) {
    parts.push(`排队第 ${queued.position} 位`)
  }
  const running = (queue.running || []).length
  parts.push(`并发 ${running}/${queue.concurrency}`)
  hint.textContent = parts.join(' · ')
  hint.style.color = retrying || queued ? '' : 'var(--tb-muted-fg)'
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
    setHint(
      result.run.status === 'queued'
        ? `已下发实验态生成任务，排队第 ${result.run.queue?.position ?? 1} 位`
        : result.noRun
          ? '已下发实验态任务：仅生成与覆盖率校验'
          : '已下发实验态任务：生成并执行浏览器用例',
      'muted',
    )
    await refreshQueueHint().catch(() => {})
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
