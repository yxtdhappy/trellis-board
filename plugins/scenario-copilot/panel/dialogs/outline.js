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
  if (!$('gen-notes').value.trim()) {
    setGenHint('请先填写需求描述或测试要点')
    return
  }
  const button = $('gen-run')
  button.disabled = true
  setGenHint('正在生成大纲，通常需要几十秒到两分钟…', 'muted')
  try {
    const caseCount = Number($('gen-cases').value)
    const job = await bridge.post('/outlines/generate', {
      title: $('gen-title').value,
      notes: $('gen-notes').value,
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
    const saved = await bridge.post('/outlines/save', {
      content: draft.content,
      name: $('gen-name').value,
      scope: task ? 'task' : 'requirement',
      taskKeys: task ? [task.taskKey] : [],
      source: 'generated',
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

/** 大纲生成改成异步任务后，这里按 2s 轮询；单次请求都很短，不受宿主 30s 超时影响。 */
async function waitOutlineJob(jobId) {
  for (let tick = 0; tick < 150; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000))
    const job = await bridge.get(`/outlines/generate?id=${encodeURIComponent(jobId)}`)
    if (job.state === 'done' && job.result) return job.result
    if (job.state === 'failed') throw new Error(job.error || '大纲生成失败')
    setGenHint(`正在生成大纲，已等待 ${(tick + 1) * 2}s…`, 'muted')
  }
  throw new Error('大纲生成超时（5 分钟），请检查 LLM 配置后重试')
}
