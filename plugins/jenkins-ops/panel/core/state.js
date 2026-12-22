const state = {
  status: null,
  jobs: [],
  filter: '',
  selected: null,
  job: null,
  theme: 'light',
  pollTimer: null,
  initialized: false,
}

const bridge = window.TrellisBridge.create()
const { toast: uiToast } = window.TrellisUI

function byId(id) {
  return document.getElementById(id)
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = String(value)
    else if (key === 'dataset') Object.assign(node.dataset, value)
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value)
    } else if (key in node) node[key] = value
    else node.setAttribute(key, String(value))
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === undefined || child === null || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

function clear(node, ...children) {
  node.replaceChildren(...children.filter(Boolean))
}

bridge.onInit(() => {
  if (state.initialized) return
  state.initialized = true
  // 宿主收到 trellis:ready 会立刻回 trellis:init，此时 views/jobs.js 可能还没执行，
  // 直接调用 load() 会抛 ReferenceError 并被 bridge 吞掉。等脚本全部解析完再加载。
  const start = () => void load()
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true })
  } else {
    start()
  }
})

function toast(message, kind = 'info') {
  const map = { ok: 'ok', bad: 'danger', warn: 'warn', info: 'info' }
  uiToast(message, map[kind] || 'info')
}

function timeAgo(timestamp) {
  if (!Number.isFinite(timestamp)) return ''
  const diff = Date.now() - timestamp
  if (diff < 60_000) return '刚刚'
  const minutes = Math.round(diff / 60_000)
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.round(hours / 24)} 天前`
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const totalSeconds = Math.round(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return minutes ? `${minutes}m ${seconds}s` : `${seconds}s`
}

const STATUS_TEXT = {
  success: '成功',
  failed: '失败',
  unstable: '不稳定',
  building: '构建中',
  aborted: '已中止',
  disabled: '已禁用',
  notbuilt: '未构建',
  unknown: '未知',
}

function statusLabel(status) {
  return STATUS_TEXT[status] || STATUS_TEXT.unknown
}

function statusOfResult(build) {
  if (!build) return 'unknown'
  if (build.building) return 'building'
  const result = String(build.result || '').toLowerCase()
  if (!result) return 'unknown'
  return result === 'success' ? 'success' : result === 'failure' ? 'failed' : result
}

function dot(status) {
  return el('span', {
    class: `dot status-${status}`,
    title: statusLabel(status),
  })
}
