const state = {
  defaults: null,
  tasks: [],
  runs: [],
  selected: null,
  timer: null,
  init: false,
  theme: 'light',
  outlineDraft: null,
}

const bridge = window.TrellisBridge.create({ timeout: 300000 })

bridge.onInit(() => {
  if (state.init) return
  state.init = true
  void boot()
})

bridge.onEvent((event) => {
  const name = event?.name
  if (name === 'scenario-copilot/run.finished' || name === 'scenario-copilot/run.started') {
    void loadRuns()
    if (state.selected) void loadRun(state.selected)
  }
})

const $ = (id) => document.getElementById(id)

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key === 'className') node.className = value
    else if (key === 'textContent') node.textContent = value
    else if (key === 'dataset') Object.assign(node.dataset, value)
    else node.setAttribute(key, value)
  }
  for (const child of children) node.append(child)
  return node
}

function formatTime(value) {
  if (!value) return '-'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}

function formatDuration(ms) {
  if (!Number.isFinite(Number(ms))) return '-'
  const seconds = Math.round(Number(ms) / 1000)
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

function setHint(message, tone = 'warn') {
  const hint = $('hint')
  hint.textContent = message || ''
  hint.style.color = tone === 'muted' ? 'var(--tb-muted-fg)' : ''
}

const STATUS_CHIP = {
  running: 'tb-chip tb-chip-warn',
  paused: 'tb-chip tb-chip-warn',
  succeeded: 'tb-chip tb-chip-ok',
  failed: 'tb-chip tb-chip-danger',
}

const STATUS_LABEL = {
  running: '运行中',
  paused: '已暂停',
  succeeded: '成功',
  failed: '失败',
}

function statusText(status) {
  return STATUS_LABEL[status] || status || '-'
}

function statusClass(status) {
  return STATUS_CHIP[status] || 'tb-chip'
}
