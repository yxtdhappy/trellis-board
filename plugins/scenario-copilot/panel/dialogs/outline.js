function setGenHint(message, tone = 'warn') {
  const hint = $('gen-hint')
  hint.textContent = message || ''
  hint.style.color = tone === 'muted' ? 'var(--tb-muted-fg)' : ''
}

function openOutlineDialog() {
  const task = selectedTask()
  $('gen-title').value = task ? task.title : ''
  $('gen-notes').value = ''
  $('gen-name').value = ''
  $('gen-preview').textContent = ''
  $('gen-preview').hidden = true
  $('gen-save').disabled = true
  state.outlineDraft = null
  setGenHint('')
  $('outline-dialog').showModal()
  $('gen-notes').focus()
}

$('generate-outline').addEventListener('click', () => openOutlineDialog())
$('gen-close').addEventListener('click', () => $('outline-dialog').close())

$('gen-run').addEventListener('click', async () => {
  const task = selectedTask()
  if (!$('gen-notes').value.trim() && !task) {
    setGenHint('请先选择任务或填写需求描述 / 测试要点')
    return
  }
  const button = $('gen-run')
  button.disabled = true
  setGenHint('正在生成大纲，通常需要几十秒到两分钟…', 'muted')
  try {
    const caseCount = Number($('gen-cases').value)
    const outlineEngine = state.defaults?.outlineEngine
    const job = await bridge.post('/outlines/generate', {
      title: $('gen-title').value,
      notes: $('gen-notes').value,
      name: $('gen-name').value,
      targetUrl: $('target')?.value || '',
      taskKey: task ? task.taskKey : '',
      requirementId: task?.requirementId || '',
      requirementCode: task?.requirementCode || '',
      targetRoute: task?.route || '',
      preview: true,
      ...(outlineEngine ? { engine: outlineEngine } : {}),
      ...(Number.isInteger(caseCount) && caseCount > 0 ? { caseCount } : {}),
    })
    const result = await waitOutlineJob(job.id)
    state.outlineDraft = result
    $('gen-preview').textContent = result.content
    $('gen-preview').hidden = false
    $('gen-save').disabled = false
    const warnings = result.warnings || []
    setGenHint(
      `已生成 ${result.cases} 个用例 / ${result.steps} 条步骤` +
        (warnings.length ? ` · ${warnings.length} 条提示：${warnings[0]}` : ''),
      warnings.length ? 'warn' : 'muted',
    )
  } catch (error) {
    setGenHint(error.message)
  } finally {
    button.disabled = false
  }
})

$('gen-save').addEventListener('click', async () => {
  const draft = state.outlineDraft
  if (!draft) return
  const button = $('gen-save')
  button.disabled = true
  try {
    const task = selectedTask()
    const requirementId = task?.requirementId && /^\d+$/.test(task.requirementId) ? task.requirementId : ''
    const requirementCode =
      task?.requirementCode ||
      (task?.requirementId && !/^\d+$/.test(task.requirementId) ? task.requirementId : '')
    const saved = await bridge.post('/outlines/save', {
      content: draft.content,
      name: $('gen-name').value,
      scope: task ? 'task' : 'requirement',
      taskKeys: task ? [task.taskKey] : [],
      requirementIds: requirementId ? [requirementId] : [],
      requirementCodes: requirementCode ? [requirementCode] : [],
      route: task?.route || '',
      source: draft.source || 'generated',
      ...(draft.prdCoverage ? { prdCoverage: draft.prdCoverage } : {}),
    })
    renderOutlines(saved.outlines || [], saved.name)
    $('outline').value = saved.name
    $('outline-dialog').close()
    setHint(`已保存大纲 ${saved.name}，可直接发起测试`, 'muted')
  } catch (error) {
    setGenHint(error.message)
  } finally {
    button.disabled = false
  }
})

/** 大纲生成是队列任务：queued / retrying（限流退避）/ running 三种中间态都要提示。 */
async function waitOutlineJob(jobId) {
  for (let tick = 0; tick < 450; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000))
    const job = await bridge.get(`/outlines/generate?id=${encodeURIComponent(jobId)}`)
    if (job.state === 'done' && job.result) return job.result
    if (job.state === 'failed') throw new Error(job.error || '大纲生成失败')
    if (job.state === 'cancelled') throw new Error('大纲生成任务已取消')
    if (job.state === 'queued') {
      setGenHint(`已排队（第 ${job.queuePosition || 1} 位），等待生成…`, 'muted')
    } else if (job.state === 'retrying') {
      const retryAt = job.nextRetryAt ? new Date(job.nextRetryAt).toLocaleTimeString('zh-CN', { hour12: false }) : ''
      setGenHint(
        `LLM 限流重试 ${job.attempt}/${job.maxAttempts}，${retryAt ? `${retryAt} 自动重试` : '等待退避'}…`,
      )
    } else {
      setGenHint(`正在生成大纲，已等待 ${(tick + 1) * 2}s…`, 'muted')
    }
  }
  throw new Error('大纲生成超时（15 分钟），请检查 LLM 配置与生成队列后重试')
}
