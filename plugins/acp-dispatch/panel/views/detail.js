function renderDetail() {
  const title = byId('task-title')
  const meta = byId('task-meta')
  const outcome = byId('outcome')
  const send = byId('send')
  const cancel = byId('cancel')
  const summary = byId('summary')
  const taskKey = state.taskKey
  if (!taskKey) {
    title.textContent = '选择一个任务'
    meta.textContent = ''
    outcome.replaceChildren()
    summary.hidden = true
    send.disabled = true
    cancel.disabled = true
    return
  }
  const runs = state.data?.runs || []
  const run = runs.find((item) => item.taskKey === taskKey) || null
  const result = run?.result || null
  const activeEntry = (state.data?.active || []).find((item) => item.taskKey === taskKey)
  const session = (state.data?.sessions || []).find((item) => item.taskKey === taskKey)
  const sessionId = activeEntry?.sessionId || result?.session?.id || session?.sessionId || null
  const status = activeEntry ? 'running' : result?.outcome?.status || run?.status || 'idle'

  title.textContent = taskLabel(taskKey)
  meta.textContent = [
    sessionId ? `session ${sessionId}` : '未建立会话',
    result?.outcome?.stopReason ? `stop ${result.outcome.stopReason}` : null,
    result?.stats?.durationMs ? `${Math.round(result.stats.durationMs / 1000)}s` : null,
    result?.stats?.toolCalls ? `${result.stats.toolCalls} 次工具调用` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const cards = [
    card('状态', status, status),
    card('会话', sessionId || '—'),
    card('开始', run?.startedAt ? new Date(run.startedAt).toLocaleString() : '—'),
    card('结束', run?.finishedAt ? new Date(run.finishedAt).toLocaleString() : '—'),
  ]
  if (result?.outcome?.error) cards.push(card('错误', result.outcome.error, 'failed'))
  outcome.replaceChildren(...cards)

  const text = result?.summary?.text
  summary.hidden = !text
  summary.textContent = text || ''

  send.disabled = state.sending || status === 'running'
  cancel.disabled = status !== 'running'
}

