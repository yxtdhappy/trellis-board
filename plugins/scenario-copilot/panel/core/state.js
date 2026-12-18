const state = {
  defaults: null,
  tasks: [],
  runs: [],
  selected: null,
  curated: null,
  entry: 'regression',
  timer: null,
  queueTimer: null,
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
  if (
    name === 'scenario-copilot/run.finished' ||
    name === 'scenario-copilot/run.started' ||
    name === 'scenario-copilot/gate.reviewed' ||
    name === 'scenario-copilot/gate.promoted' ||
    name === 'scenario-copilot/gate.rollback' ||
    name === 'scenario-copilot/gate.invalidated' ||
    name === 'scenario-copilot/generation.queued' ||
    name === 'scenario-copilot/generation.retrying' ||
    name === 'scenario-copilot/generation.failed'
  ) {
    void loadRuns()
    if (state.selected) void loadRun(state.selected)
    void refreshQueueHint()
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
  queued: 'tb-chip tb-chip-warn',
  retrying: 'tb-chip tb-chip-warn',
  running: 'tb-chip tb-chip-warn',
  paused: 'tb-chip tb-chip-warn',
  experimental: 'tb-chip tb-chip-experimental',
  succeeded: 'tb-chip tb-chip-ok',
  failed: 'tb-chip tb-chip-danger',
  cancelled: 'tb-chip',
}

const STATUS_LABEL = {
  queued: '排队中',
  retrying: '限流重试中',
  running: '运行中',
  paused: '已暂停',
  experimental: '实验态',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
}

function statusText(status) {
  return STATUS_LABEL[status] || status || '-'
}

// 门禁生命周期与运行状态是两件事：徽标必须分开，否则 "stable + failed" 会互相覆盖。
const GATE_CHIP = {
  draft: 'tb-chip',
  reviewed: 'tb-chip tb-chip-warn',
  stable: 'tb-chip tb-chip-ok',
}

const GATE_LABEL = {
  draft: '草案',
  reviewed: '已审核',
  stable: '已稳定',
}

function gateStateText(run) {
  const state = run?.gate?.state
  return GATE_LABEL[state] || GATE_LABEL.draft
}

function gateStateClass(run) {
  return GATE_CHIP[run?.gate?.state] || GATE_CHIP.draft
}

function statusClass(status) {
  return STATUS_CHIP[status] || 'tb-chip'
}
