const state = {
  data: null,
  taskKey: null,
  sending: false,
}

const bridge = window.TrellisBridge.create()
const { chip } = window.TrellisUI

function byId(id) {
  return document.getElementById(id)
}

bridge.onInit(() => {
  void load()
})

bridge.onEvent((event) => {
  const name = event?.name || ''
  if (!name.startsWith('acp-dispatch/session.')) return
  if (name === 'acp-dispatch/session.started') setStatus('运行中…')
  if (name === 'acp-dispatch/session.finished') setStatus('已完成')
  void load()
})

const CHIP_KIND = { succeeded: 'ok', failed: 'danger', timeout: 'danger', running: 'warn' }

function setStatus(text) {
  byId('prompt-status').textContent = text || ''
}

function taskLabel(taskKey) {
  return String(taskKey || '').split('::')[1] || taskKey || '未知任务'
}

function latestRuns(runs) {
  const map = new Map()
  for (const run of runs) {
    if (!map.has(run.taskKey)) map.set(run.taskKey, run)
  }
  return map
}

function span(className, text) {
  const node = document.createElement('span')
  node.className = className
  node.textContent = text
  return node
}

