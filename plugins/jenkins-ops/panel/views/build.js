function collectParameters() {
  const job = state.job
  const parameters = {}
  const form = byId('build-form')
  if (!form || !job?.parameters?.length) return parameters
  for (const definition of job.parameters) {
    const field = form.elements.namedItem(definition.name)
    if (!field) continue
    parameters[definition.name] =
      definition.type === 'BooleanParameterDefinition' ? Boolean(field.checked) : field.value
  }
  return parameters
}

async function triggerBuild() {
  const button = byId('do-build')
  const output = byId('build-result')
  button.disabled = true
  output.textContent = '正在触发构建…'
  try {
    const result = await bridge.post('/build', {
      job: state.job.name,
      parameters: collectParameters(),
      wait: true,
    })
    output.textContent = result.buildNumber
      ? `已进入队列 #${result.queueId ?? '?'}，构建号 #${result.buildNumber}`
      : `已进入队列 #${result.queueId ?? '?'}（等待执行）`
    toast('构建已触发', 'ok')
    await selectJob(state.job.name)
  } catch (error) {
    output.textContent = `触发失败：${error.message}`
    toast(error.message, 'bad')
  } finally {
    button.disabled = false
  }
}

async function stopBuild() {
  const last = state.job?.lastBuild
  if (!last) return
  try {
    await bridge.post('/build/stop', { job: state.job.name, number: last.number })
    toast(`已请求中止 #${last.number}`, 'ok')
    await selectJob(state.job.name)
  } catch (error) {
    toast(error.message, 'bad')
  }
}

async function showLog(number) {
  const dialog = byId('log-dialog')
  byId('log-title').textContent = `${state.job.name} · #${number} 控制台输出`
  byId('log-body').textContent = '加载中…'
  byId('log-hint').textContent = ''
  dialog.showModal()
  try {
    const data = await bridge.get(
      `/log?job=${encodeURIComponent(state.job.name)}&number=${encodeURIComponent(number)}&tail=500`,
    )
    byId('log-body').textContent = data.text || '(没有输出)'
    byId('log-body').scrollTop = byId('log-body').scrollHeight
    byId('log-hint').textContent = data.truncated
      ? `已显示最后 500 行（共 ${data.totalLines} 行）`
      : `共 ${data.totalLines} 行`
  } catch (error) {
    byId('log-body').textContent = error.message
  }
}

async function showArtifacts(number) {
  const dialog = byId('log-dialog')
  const container = byId('log-body')
  byId('log-title').textContent = `${state.job.name} · #${number} 产物`
  byId('log-hint').textContent = ''
  container.textContent = '加载中…'
  dialog.showModal()
  try {
    const data = await bridge.get(
      `/artifacts?job=${encodeURIComponent(state.job.name)}&number=${encodeURIComponent(number)}`,
    )
    if (!data.artifacts?.length) {
      container.textContent = '这次构建没有产物。'
      return
    }
    const base = state.status?.baseUrl || ''
    clear(
      container,
      ...data.artifacts.map((artifact) => {
        const href = `${base}${artifact.downloadPath}`
        return el('div', { class: 'artifact' }, [
          el('span', {
            class: 'artifact-name',
            text: artifact.displayPath || artifact.fileName,
          }),
          el('button', {
            class: 'tb-btn tb-btn-ghost tb-btn-sm',
            type: 'button',
            text: '复制链接',
            onclick: () => {
              navigator.clipboard
                ?.writeText(href)
                .then(() => toast('链接已复制', 'ok'))
                .catch(() => toast('复制失败，请手动复制', 'bad'))
            },
          }),
        ])
      }),
    )
  } catch (error) {
    container.textContent = error.message
  }
}

async function showQueue() {
  const dialog = byId('queue-dialog')
  const container = byId('queue-body')
  container.textContent = '加载中…'
  dialog.showModal()
  try {
    const data = await bridge.get('/queue')
    if (!data.items?.length) {
      container.textContent = '队列为空。'
      return
    }
    clear(
      container,
      ...data.items.map((item) =>
        el('div', { class: 'queue-item' }, [
          el('div', {}, [
            el('strong', { text: item.job || `队列项 ${item.id}` }),
            el('div', {
              class: 'tb-muted tb-small',
              text: `${item.why || '等待执行'}${item.stuck ? ' · 卡住' : ''}`,
            }),
          ]),
          el('button', {
            class: 'tb-btn tb-btn-danger tb-btn-sm',
            type: 'button',
            text: '取消',
            disabled: item.cancelable === false,
            onclick: async () => {
              try {
                await bridge.post('/queue/cancel', { id: item.id })
                toast('已取消', 'ok')
                await showQueue()
              } catch (error) {
                toast(error.message, 'bad')
              }
            },
          }),
        ]),
      ),
    )
  } catch (error) {
    container.textContent = error.message
  }
}
