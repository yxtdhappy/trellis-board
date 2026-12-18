/**
 * 生成队列：计数信号量 + FIFO + 429 分类 + 指数退避。
 *
 * 大纲生成（LLM）与 pipeline 运行共用同一个信号量，避免同时打 LLM 把限流放大；
 * 状态机 `queued → running → (done | retrying → queued → … | failed)`，`retrying`
 * 带 `nextRetryAt`，到点自动重新入队。只有 429（RATE_LIMITED）会重试。
 */

const MAX_CONCURRENCY = 4
const MAX_ATTEMPTS = 6

export const RATE_LIMITED = 'RATE_LIMITED'

function clampConcurrency(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number < 1) return 1
  return Math.max(1, Math.min(MAX_CONCURRENCY, Math.round(number)))
}

export function classifyGenerationError(value) {
  const text = String(value ?? '')
  if (!text) return 'UNKNOWN'
  if (/HTTP\s*429|rate[\s_-]?limit|too many requests|限流/i.test(text)) return RATE_LIMITED
  if (/timeout|timed out|ETIMEDOUT|超时/i.test(text)) return 'TIMEOUT'
  if (/LLM request failed|HTTP\s*[45]\d{2}|ECONNRESET|socket hang up|fetch failed/i.test(text)) {
    return 'LLM_ERROR'
  }
  return 'UNKNOWN'
}

/**
 * `retry_after: 18000`（毫秒）与 `retrying in 18s`（秒）两种等待提示；没有则返回 0。
 * 无单位时按各自约定解释：retry_after 是毫秒，retrying in 是秒。
 */
export function parseRetryAfter(value) {
  const text = String(value ?? '')
  const match =
    /retry[\s_-]?after[^0-9]{0,12}(\d+(?:\.\d+)?)\s*(ms|s|秒|毫秒)?/i.exec(text) ||
    /retrying in[^0-9]{0,12}(\d+(?:\.\d+)?)\s*(ms|s|秒|毫秒)?/i.exec(text)
  if (!match) return 0
  const amount = Number(match[1])
  if (!Number.isFinite(amount) || amount <= 0) return 0
  const unit = String(match[2] || '').toLowerCase()
  if (unit === 'ms' || unit === '毫秒') return amount
  if (unit === 's' || unit === '秒') return amount * 1000
  return /retry[\s_-]?after/i.test(match[0]) ? amount : amount * 1000
}

/** `min(maxMs, baseMs * 2^(attempt-1))`，±20% 抖动，避免同时重试撞在一起。 */
export function backoffDelay(
  attempt,
  { baseMs = 5000, maxMs = 60_000, random = Math.random } = {},
) {
  const step = Math.max(1, Math.round(Number(attempt) || 1))
  const base = Math.max(1, Number(baseMs) || 1)
  const cap = Math.max(base, Number(maxMs) || base)
  const raw = Math.min(cap, base * 2 ** (step - 1))
  const jitter = 0.8 + 0.4 * Math.min(Math.max(Number(random()) || 0, 0), 1)
  return Math.round(Math.min(cap, Math.max(1, raw * jitter)))
}

export function createGenerationQueue({
  concurrency = 1,
  attempts = 2,
  baseMs = 5000,
  maxMs = 60_000,
  now = () => Date.now(),
  random = Math.random,
  onEvent = () => {},
} = {}) {
  let limit = clampConcurrency(concurrency)
  let retryAttempts = Math.max(0, Math.min(MAX_ATTEMPTS - 1, Math.round(Number(attempts) || 0)))
  let retryBaseMs = Math.max(1, Number(baseMs) || 5000)
  let disposed = false

  const entries = new Map()
  const pending = []
  const running = new Set()
  const timers = new Map()

  function stamp(at = now()) {
    return new Date(at).toISOString()
  }

  function describe(entry) {
    const queuedIndex = pending.indexOf(entry.id)
    return {
      id: entry.id,
      kind: entry.kind,
      label: entry.label,
      state: entry.state,
      position: queuedIndex >= 0 ? queuedIndex + 1 : 0,
      attempt: entry.attempt,
      maxAttempts: entry.maxAttempts,
      enqueuedAt: entry.enqueuedAt,
      startedAt: entry.startedAt,
      finishedAt: entry.finishedAt,
      nextRetryAt: entry.nextRetryAt,
      errorCode: entry.errorCode,
      error: entry.error,
    }
  }

  function emit(event, entry) {
    try {
      onEvent(event, describe(entry))
    } catch {
      // 观察者异常不能打断队列推进。
    }
  }

  function pump() {
    if (disposed) return
    while (running.size < limit) {
      const key = pending.shift()
      if (key === undefined) return
      const entry = entries.get(key)
      if (!entry || entry.state !== 'queued') continue
      begin(entry)
    }
  }

  function begin(entry) {
    running.add(entry.id)
    entry.attempt += 1
    entry.state = 'running'
    entry.startedAt = stamp()
    entry.finishedAt = ''
    entry.nextRetryAt = ''
    emit('started', entry)
    Promise.resolve()
      .then(() => entry.start(describe(entry)))
      .then((result) => settle(entry, null, result))
      .catch((error) => settle(entry, error))
  }

  function settle(entry, error, result) {
    running.delete(entry.id)
    if (disposed || entry.state === 'cancelled') {
      pump()
      return
    }
    if (!error) {
      entry.state = 'done'
      entry.result = result
      entry.error = ''
      entry.errorCode = ''
      entry.finishedAt = stamp()
      emit('done', entry)
      entries.delete(entry.id)
      pump()
      return
    }
    const message = String(error?.message || error)
    entry.error = message
    entry.errorCode = classifyGenerationError(message)
    entry.finishedAt = stamp()
    if (entry.errorCode === RATE_LIMITED && entry.attempt < entry.maxAttempts) {
      const delayMs = Math.max(
        backoffDelay(entry.attempt, { baseMs: retryBaseMs, maxMs, random }),
        parseRetryAfter(message),
      )
      entry.delayMs = delayMs
      entry.state = 'retrying'
      entry.nextRetryAt = stamp(now() + delayMs)
      emit('retrying', entry)
      const timer = setTimeout(() => {
        timers.delete(entry.id)
        if (disposed || entry.state !== 'retrying') return
        entry.state = 'queued'
        entry.finishedAt = ''
        entry.nextRetryAt = ''
        pending.push(entry.id)
        emit('queued', entry)
        pump()
      }, delayMs)
      timer.unref?.()
      timers.set(entry.id, timer)
      return
    }
    entry.state = 'failed'
    emit('failed', entry)
    entries.delete(entry.id)
    pump()
  }

  function enqueue({ id, kind = 'outline', label = '', start, maxAttempts } = {}) {
    if (disposed) throw new Error('生成队列已停止')
    if (typeof start !== 'function') throw new Error('生成队列任务缺少 start')
    const key = String(id ?? '')
    const cap = Number.isFinite(Number(maxAttempts))
      ? Math.max(1, Math.min(MAX_ATTEMPTS, Math.round(Number(maxAttempts))))
      : 1 + retryAttempts
    const entry = {
      id: key,
      kind,
      label: String(label ?? ''),
      start,
      state: 'queued',
      attempt: 0,
      maxAttempts: cap,
      enqueuedAt: stamp(),
      startedAt: '',
      finishedAt: '',
      nextRetryAt: '',
      errorCode: '',
      error: '',
      delayMs: 0,
    }
    entries.set(key, entry)
    pending.push(key)
    emit('queued', entry)
    pump()
    return describe(entry)
  }

  function cancel(id) {
    const key = String(id ?? '')
    const entry = entries.get(key)
    if (!entry) return false
    if (entry.state === 'queued') {
      const index = pending.indexOf(key)
      if (index >= 0) pending.splice(index, 1)
    } else if (entry.state === 'retrying') {
      const timer = timers.get(key)
      if (timer) clearTimeout(timer)
      timers.delete(key)
    } else {
      return false
    }
    entry.state = 'cancelled'
    entry.finishedAt = stamp()
    entry.nextRetryAt = ''
    emit('cancelled', entry)
    entries.delete(key)
    return true
  }

  function snapshot() {
    const queued = pending
      .map((key) => entries.get(key))
      .filter(Boolean)
      .map((entry) => ({ ...describe(entry), position: pending.indexOf(entry.id) + 1 }))
    const runningList = [...entries.values()]
      .filter((entry) => entry.state === 'running')
      .map(describe)
    const retrying = [...entries.values()]
      .filter((entry) => entry.state === 'retrying')
      .map((entry) => ({ ...describe(entry), delayMs: entry.delayMs || 0 }))
    return { concurrency: limit, running: runningList, queued, retrying }
  }

  function setConcurrency(value) {
    limit = clampConcurrency(value)
    pump()
  }

  function setRetry({ attempts: nextAttempts, baseMs: nextBaseMs } = {}) {
    if (nextAttempts !== undefined) {
      retryAttempts = Math.max(0, Math.min(MAX_ATTEMPTS - 1, Math.round(Number(nextAttempts) || 0)))
    }
    if (nextBaseMs !== undefined) retryBaseMs = Math.max(1, Number(nextBaseMs) || 5000)
  }

  function dispose() {
    disposed = true
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    for (const entry of entries.values()) {
      if (entry.state === 'queued' || entry.state === 'retrying') {
        entry.state = 'cancelled'
        entry.finishedAt = stamp()
        emit('cancelled', entry)
      }
    }
    pending.length = 0
  }

  return { enqueue, cancel, snapshot, setConcurrency, setRetry, dispose }
}
