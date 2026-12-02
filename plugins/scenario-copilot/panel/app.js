async function resumeSelected(action, button) {
  if (!state.selected) return
  button.disabled = true
  try {
    const result = await bridge.post('/runs/resume', {
      id: state.selected,
      action,
      username: $('username').value,
      password: $('password').value,
      orgName: $('org').value,
    })
    state.selected = result.run.id
    await loadRuns()
    await loadRun(result.run.id)
    startPolling()
    const ACTION_HINTS = {
      next: `已继续下一阶段：${result.run.stage}`,
      'only-failed': '已开始仅重跑失败用例',
      regenerate: '已开始重新生成',
    }
    setHint(ACTION_HINTS[action] || '已开始续跑', 'muted')
  } catch (error) {
    setHint(error.message)
  } finally {
    button.disabled = false
  }
}

$('resume-next').addEventListener('click', () => resumeSelected('next', $('resume-next')))
$('retry-failed').addEventListener('click', () => resumeSelected('only-failed', $('retry-failed')))
$('regenerate').addEventListener('click', () => resumeSelected('regenerate', $('regenerate')))
