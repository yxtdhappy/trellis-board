async function load() {
  try {
    state.data = await bridge.get('/panel/data')
    byId('agent-label').textContent = state.data.configured ? state.data.agent || 'agent' : '未配置'
    if (!state.taskKey) {
      const first =
        (state.data.tasks || [])[0]?.taskKey ||
        (state.data.runs || [])[0]?.taskKey ||
        (state.data.sessions || [])[0]?.taskKey
      if (first) state.taskKey = first
    }
    renderList()
    renderDetail()
  } catch (error) {
    setStatus(error.message)
  }
}

async function send() {
  if (!state.taskKey || state.sending) return
  const input = byId('prompt-text')
  const text = input.value.trim()
  if (!text) {
    setStatus('请输入命令')
    return
  }
  state.sending = true
  setStatus('已发送，等待 agent…')
  renderDetail()
  try {
    await bridge.post('/panel/prompt', { taskKey: state.taskKey, text })
    input.value = ''
    setStatus('已完成')
  } catch (error) {
    setStatus(error.message)
  } finally {
    state.sending = false
    await load()
  }
}

async function cancel() {
  if (!state.taskKey) return
  setStatus('取消中…')
  try {
    await bridge.post('/panel/cancel', { taskKey: state.taskKey })
    setStatus('已请求取消')
  } catch (error) {
    setStatus(error.message)
  }
}

byId('send').addEventListener('click', () => void send())
byId('cancel').addEventListener('click', () => void cancel())
byId('refresh').addEventListener('click', () => void load())
