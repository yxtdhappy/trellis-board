import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const QUEUE_FILE = 'agent-audit-queue.jsonl'
const MAX_RECORDS = 10_000
const MAX_QUEUE_BYTES = 10 * 1024 * 1024
const MAX_BATCH_RECORDS = 50
const MAX_BATCH_BYTES = 256 * 1024
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const DEBOUNCE_MS = 5_000
const RETRY_MS = 60_000
const REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/
const ENDPOINT = /^\/agent(?:\/[a-z0-9_-]+)+$/
const SAFE_TOKEN = /^[A-Za-z0-9._:-]{1,80}$/
const PLUGIN_VERSION = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,31}$/
const STAGE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/
const REQUIREMENT_CODE = /^R\d{1,32}$/
const WORKITEM_CODE = /^[TB]\d{1,32}$/
const PENDING_STAGES = new Set([
  'prepared',
  'saving',
  'saved',
  'flowStarting',
  'flowStarted',
  'saveUnknown',
  'flowStartUnknown',
  'verifyPending',
  'linkPending',
])

function safeString(value, pattern, max) {
  const text = String(value ?? '').trim()
  return text && text.length <= max && (!pattern || pattern.test(text)) ? text : null
}

export function readAuditUploadConfig(file) {
  if (!file) return null
  let text = ''
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return null
  } finally {
    try {
      fs.rmSync(file)
    } catch {
      // 临时文件可能已经被 Rust 侧兜底删除。
    }
  }
  try {
    const value = JSON.parse(text)
    if (Number(value?.schemaVersion) !== 1) return null
    const url = new URL(String(value?.serverUrl || ''))
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return null
    }
    const credential = String(value?.credential || '').trim()
    if (credential.length < 32 || /\s/.test(credential)) return null
    return { serverUrl: url.toString().replace(/\/$/, ''), credential }
  } catch {
    return null
  }
}

export function classifyAuditResult({ status, body, operation } = {}) {
  const numericStatus = Number(status)
  const stage = String(operation?.stage || '')
  if (
    !Number.isInteger(numericStatus) ||
    numericStatus < 200 ||
    numericStatus >= 300 ||
    stage === 'failed' ||
    stage === 'flowStartFailed'
  ) {
    return 'failed'
  }
  if (numericStatus === 202 || PENDING_STAGES.has(stage)) return 'pending'
  if (body?.ok === false) return 'failed'
  return 'success'
}

export function extractAuditResponse({ body, headers, fallbackStage = 'request' } = {}) {
  const value = body && typeof body === 'object' && !Array.isArray(body) ? body : null
  const operation =
    value?.operation && typeof value.operation === 'object' && !Array.isArray(value.operation)
      ? value.operation
      : null
  const stage =
    operation?.stage ||
    value?.detail?.stage ||
    headers?.['x-witops-stage'] ||
    value?.stage ||
    fallbackStage ||
    'request'
  return { operation, stage: String(stage) }
}

export function pruneAuditRecords(records, nowMs = Date.now()) {
  const cutoff = nowMs - RETENTION_MS
  return records.filter((record) => {
    const occurredAt = Date.parse(record?.occurredAt)
    return Number.isFinite(occurredAt) && occurredAt >= cutoff
  })
}

function normalizeQueuedRecord(value, nowMs) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const occurredAt = Date.parse(value.occurredAt)
  if (!Number.isFinite(occurredAt) || occurredAt < nowMs - RETENTION_MS) return null
  const requestId = safeString(value.requestId, REQUEST_ID, 128)
  const endpoint = safeString(value.endpoint, ENDPOINT, 200)
  const pluginVersion = safeString(value.pluginVersion, PLUGIN_VERSION, 32)
  const stage = safeString(value.stage, STAGE, 40)
  const method = String(value.method || '').toUpperCase()
  const kind = safeString(value.kind, null, 16)
  const result = safeString(value.result, null, 16)
  const httpStatus = Number(value.httpStatus)
  const durationMs = Number(value.durationMs)
  if (
    !requestId ||
    !endpoint ||
    !pluginVersion ||
    !stage ||
    !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ||
    !['task', 'bug', 'unknown'].includes(kind) ||
    !['success', 'failed', 'pending'].includes(result) ||
    !Number.isInteger(httpStatus) ||
    httpStatus < 100 ||
    httpStatus > 599 ||
    !Number.isInteger(durationMs)
  ) {
    return null
  }
  return {
    schemaVersion: 1,
    requestId,
    occurredAt: new Date(occurredAt).toISOString(),
    pluginId: 'witops-core',
    pluginVersion,
    method,
    endpoint,
    kind,
    stage,
    result,
    httpStatus,
    upstreamCode: safeString(value.upstreamCode, SAFE_TOKEN, 80),
    requirementCode: safeString(value.requirementCode, REQUIREMENT_CODE, 40),
    workitemCode: safeString(value.workitemCode, WORKITEM_CODE, 40),
    durationMs: Math.max(0, Math.min(24 * 60 * 60 * 1000, durationMs)),
    idempotencyKeyPrefix: safeString(value.idempotencyKeyPrefix, SAFE_TOKEN, 16),
  }
}

function lineBytes(record) {
  return Buffer.byteLength(JSON.stringify(record)) + 1
}

export function createAgentAudit({
  dataDir,
  uploadConfig = null,
  fetchImpl = globalThis.fetch,
  logger = console,
  now = () => new Date(),
  debounceMs = DEBOUNCE_MS,
  retryMs = RETRY_MS,
} = {}) {
  if (!dataDir) throw new Error('缺少审计队列目录')
  const queueFile = path.join(dataDir, QUEUE_FILE)
  const temporaryFile = `${queueFile}.${process.pid}.tmp`
  let records = []
  let queueBytes = 0
  let uploadTimer = null
  let trailingTimer = null
  let uploading = false
  let uploadAgain = false
  let stopped = false
  let state = uploadConfig ? 'idle' : 'blocked'
  let lastAttemptAt = null
  let lastSuccessAt = null
  let lastErrorCode = null

  function rewriteQueue(nextRecords = records) {
    fs.mkdirSync(path.dirname(queueFile), { recursive: true })
    const body = nextRecords.map((record) => JSON.stringify(record)).join('\n')
    fs.writeFileSync(temporaryFile, body ? `${body}\n` : '', 'utf8')
    fs.renameSync(temporaryFile, queueFile)
    records = nextRecords
    queueBytes = records.reduce((total, record) => total + lineBytes(record), 0)
  }

  function loadQueue() {
    let text = ''
    try {
      text = fs.readFileSync(queueFile, 'utf8')
    } catch {
      return
    }
    const nowMs = now().getTime()
    const byId = new Map()
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      let parsed = null
      try {
        parsed = JSON.parse(line)
      } catch {
        continue
      }
      const record = normalizeQueuedRecord(parsed, nowMs)
      if (record) byId.set(record.requestId, record)
    }
    records = [...byId.values()]
    queueBytes = records.reduce((total, record) => total + lineBytes(record), 0)
    trimQueue()
    rewriteQueue(records)
  }

  function isHighRiskFailure(record) {
    return record.result === 'failed' && ['/agent/create', '/agent/link'].includes(record.endpoint)
  }

  function trimQueue() {
    while (records.length > MAX_RECORDS || queueBytes > MAX_QUEUE_BYTES) {
      let index = records.findIndex((record) => !isHighRiskFailure(record))
      if (index < 0) index = 0
      const [removed] = records.splice(index, 1)
      queueBytes -= lineBytes(removed)
    }
  }

  function status() {
    return {
      state,
      backlog: records.length,
      lastAttemptAt,
      lastSuccessAt,
      lastErrorCode,
    }
  }

  function scheduleUpload(delay = 0) {
    if (stopped || !uploadConfig) return
    if (uploading) {
      uploadAgain = true
      return
    }
    if (uploadTimer) clearTimeout(uploadTimer)
    uploadTimer = setTimeout(() => {
      uploadTimer = null
      void upload()
    }, delay)
    uploadTimer.unref?.()
  }

  function scheduleTrailing() {
    if (stopped || !uploadConfig) return
    if (trailingTimer) clearTimeout(trailingTimer)
    trailingTimer = setTimeout(() => {
      trailingTimer = null
      scheduleUpload(0)
    }, debounceMs)
    trailingTimer.unref?.()
  }

  function record(summary) {
    const nowMs = now().getTime()
    const normalized = normalizeQueuedRecord(
      {
        schemaVersion: 1,
        requestId: summary?.requestId || randomUUID(),
        occurredAt: summary?.occurredAt || new Date(nowMs).toISOString(),
        pluginId: 'witops-core',
        pluginVersion: summary?.pluginVersion,
        method: summary?.method,
        endpoint: summary?.endpoint,
        kind: summary?.kind || 'unknown',
        stage: summary?.stage || 'request',
        result: summary?.result,
        httpStatus: summary?.httpStatus,
        upstreamCode: summary?.upstreamCode,
        requirementCode: summary?.requirementCode,
        workitemCode: summary?.workitemCode,
        durationMs: summary?.durationMs,
        idempotencyKeyPrefix: summary?.idempotencyKeyPrefix,
      },
      nowMs,
    )
    if (!normalized) return null
    try {
      const existing = records.findIndex((item) => item.requestId === normalized.requestId)
      if (existing >= 0) {
        const next = [...records]
        next.splice(existing, 1)
        next.push(normalized)
        rewriteQueue(next)
      } else {
        fs.mkdirSync(path.dirname(queueFile), { recursive: true })
        fs.appendFileSync(queueFile, `${JSON.stringify(normalized)}\n`, 'utf8')
        records.push(normalized)
        queueBytes += lineBytes(normalized)
        if (records.length > MAX_RECORDS || queueBytes > MAX_QUEUE_BYTES) {
          trimQueue()
          rewriteQueue()
        }
      }
      scheduleUpload(0)
      scheduleTrailing()
      return normalized
    } catch (error) {
      state = 'blocked'
      lastErrorCode = 'QUEUE_IO'
      logger.warn('WitOps Agent 审计队列写入失败', {
        error: error instanceof Error ? error.message : String(error),
      })
      return null
    }
  }

  function nextBatch() {
    const batch = []
    let bytes = Buffer.byteLength('{"records":[]}')
    for (const record of records) {
      const size = lineBytes(record)
      if (batch.length && bytes + size > MAX_BATCH_BYTES) break
      batch.push(record)
      bytes += size
      if (batch.length >= MAX_BATCH_RECORDS) break
    }
    return batch
  }

  async function upload({ force = false } = {}) {
    if ((stopped && !force) || !uploadConfig || uploading || !records.length) return
    uploading = true
    uploadAgain = false
    let nextUploadDelay = null
    try {
      const retained = pruneAuditRecords(records, now().getTime())
      if (retained.length !== records.length) rewriteQueue(retained)
      if (!records.length) {
        state = 'idle'
        return
      }
      lastAttemptAt = now().toISOString()
      const batch = nextBatch()
      const response = await fetchImpl(`${uploadConfig.serverUrl}/api/agent/witops-audit`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${uploadConfig.credential}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ records: batch }),
        signal: AbortSignal.timeout(10_000),
      })
      if (response.ok) {
        const acknowledged = new Set(batch.map((record) => record.requestId))
        rewriteQueue(records.filter((record) => !acknowledged.has(record.requestId)))
        state = 'idle'
        lastSuccessAt = now().toISOString()
        lastErrorCode = null
        logger.info('WitOps Agent 审计上传完成', {
          batch: batch.length,
          requestIdCount: batch.length,
        })
        if (records.length) nextUploadDelay = 0
        return
      }
      lastErrorCode = `HTTP_${response.status}`
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        state = 'blocked'
        return
      }
      state = 'retry'
      logger.warn('WitOps Agent 审计上传失败', {
        code: lastErrorCode,
        backlog: records.length,
      })
      nextUploadDelay = retryMs
    } catch (error) {
      const queueIo = ['EACCES', 'EISDIR', 'ENOSPC', 'EPERM', 'EROFS'].includes(error?.code)
      state = queueIo ? 'blocked' : 'retry'
      lastErrorCode = queueIo ? 'QUEUE_IO' : error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK'
      logger.warn('WitOps Agent 审计上传失败', { code: lastErrorCode, backlog: records.length })
      if (!queueIo) nextUploadDelay = retryMs
    } finally {
      uploading = false
      if (!stopped && nextUploadDelay != null) scheduleUpload(nextUploadDelay)
      else if (uploadAgain && !stopped) scheduleUpload(debounceMs)
    }
  }

  try {
    loadQueue()
  } catch (error) {
    state = 'blocked'
    lastErrorCode = 'QUEUE_IO'
    logger.warn('WitOps Agent 审计队列读取失败', {
      error: error instanceof Error ? error.message : String(error),
    })
  }

  return {
    record,
    status,
    start() {
      stopped = false
      if (records.length) scheduleUpload(0)
    },
    async stop() {
      stopped = true
      if (uploadTimer) clearTimeout(uploadTimer)
      if (trailingTimer) clearTimeout(trailingTimer)
      uploadTimer = null
      trailingTimer = null
      if (!uploadConfig || !records.length) return status()
      try {
        await Promise.race([
          upload({ force: true }),
          new Promise((resolve) => {
            const timer = setTimeout(resolve, 2_000)
            timer.unref?.()
          }),
        ])
      } catch {
        // 停止阶段只做尽力上传，队列已持久化。
      }
      return status()
    },
    flush: upload,
  }
}
