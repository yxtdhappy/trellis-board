import { appendAuditEvent } from './audit.js'
import { withTransaction } from '../database-transaction.js'
import { ERROR_CODES, teamError } from './errors.js'

export const WITOPS_AGENT_AUDIT_ACTION = 'witops_agent_api_call'
export const WITOPS_AGENT_AUDIT_MAX_BYTES = 256 * 1024

const MAX_RECORDS = 50
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const MAX_FUTURE_MS = 5 * 60 * 1000
const REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/
const ENDPOINT = /^\/agent(?:\/[a-z0-9_-]+)+$/
const SAFE_TOKEN = /^[A-Za-z0-9._:-]{1,80}$/
const PLUGIN_VERSION = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,31}$/
const STAGE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/
const REQUIREMENT_CODE = /^R\d{1,32}$/
const WORKITEM_CODE = /^[TB]\d{1,32}$/
const KINDS = new Set(['task', 'bug', 'unknown'])
const RESULTS = new Set(['success', 'failed', 'pending'])
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])

function invalid(message) {
  throw teamError(400, ERROR_CODES.INVALID_INPUT, message)
}

function requiredString(value, name, pattern, max = 200) {
  const text = String(value ?? '').trim()
  if (!text || text.length > max || (pattern && !pattern.test(text))) {
    invalid(`${name} 格式无效`)
  }
  return text
}

function optionalString(value, name, pattern) {
  if (value == null || value === '') return null
  return requiredString(value, name, pattern)
}

function integer(value, name, min, max) {
  const number = Number(value)
  if (!Number.isInteger(number) || number < min || number > max) {
    invalid(`${name} 格式无效`)
  }
  return number
}

function normalizeRecord(record, nowMs) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    invalid('审计记录必须是对象')
  }
  if (Number(record.schemaVersion) !== 1) invalid('审计记录 schemaVersion 必须为 1')
  const occurredAt = requiredString(record.occurredAt, 'occurredAt', null, 40)
  const occurredMs = Date.parse(occurredAt)
  if (
    !Number.isFinite(occurredMs) ||
    occurredMs < nowMs - MAX_AGE_MS ||
    occurredMs > nowMs + MAX_FUTURE_MS
  ) {
    invalid('occurredAt 超出允许范围')
  }
  const kind = requiredString(record.kind, 'kind', null, 16)
  const result = requiredString(record.result, 'result', null, 16)
  const method = requiredString(record.method, 'method', null, 8).toUpperCase()
  if (!KINDS.has(kind)) invalid('kind 不受支持')
  if (!RESULTS.has(result)) invalid('result 不受支持')
  if (!METHODS.has(method)) invalid('method 不受支持')
  if (record.pluginId !== 'witops-core') invalid('pluginId 必须为 witops-core')

  return {
    schemaVersion: 1,
    requestId: requiredString(record.requestId, 'requestId', REQUEST_ID, 128),
    occurredAt: new Date(occurredMs).toISOString(),
    pluginId: 'witops-core',
    pluginVersion: requiredString(record.pluginVersion, 'pluginVersion', PLUGIN_VERSION, 32),
    method,
    endpoint: requiredString(record.endpoint, 'endpoint', ENDPOINT, 200),
    kind,
    stage: requiredString(record.stage, 'stage', STAGE, 40),
    result,
    httpStatus: integer(record.httpStatus, 'httpStatus', 100, 599),
    upstreamCode: optionalString(record.upstreamCode, 'upstreamCode', SAFE_TOKEN),
    requirementCode: optionalString(record.requirementCode, 'requirementCode', REQUIREMENT_CODE),
    workitemCode: optionalString(record.workitemCode, 'workitemCode', WORKITEM_CODE),
    durationMs: integer(record.durationMs, 'durationMs', 0, 24 * 60 * 60 * 1000),
    idempotencyKeyPrefix: optionalString(
      record.idempotencyKeyPrefix,
      'idempotencyKeyPrefix',
      SAFE_TOKEN,
    ),
  }
}

export function acceptWitopsAgentAudit(db, agent, body, { now = new Date() } = {}) {
  if (!agent?.id || !agent?.userId) invalid('Agent 身份无效')
  const records = body?.records
  if (!Array.isArray(records) || records.length < 1 || records.length > MAX_RECORDS) {
    invalid(`records 必须包含 1-${MAX_RECORDS} 条记录`)
  }
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime()
  if (!Number.isFinite(nowMs)) invalid('服务端时间无效')
  const normalized = records.map((record) => normalizeRecord(record, nowMs))

  return withTransaction(db, () => {
    const duplicates = []
    const seen = new Set()
    const exists = db.prepare(`
      SELECT 1
      FROM audit_event
      WHERE action = ? AND correlation_id = ?
      LIMIT 1
    `)
    for (const record of normalized) {
      if (seen.has(record.requestId) || exists.get(WITOPS_AGENT_AUDIT_ACTION, record.requestId)) {
        duplicates.push(record.requestId)
        continue
      }
      seen.add(record.requestId)
      appendAuditEvent(db, {
        actorUserId: agent.userId,
        actorAgentId: agent.id,
        action: WITOPS_AGENT_AUDIT_ACTION,
        targetType: 'witops_workitem',
        targetId: record.requestId,
        result: record.result,
        correlationId: record.requestId,
        occurredAt: record.occurredAt,
        detail: {
          pluginId: record.pluginId,
          pluginVersion: record.pluginVersion,
          method: record.method,
          endpoint: record.endpoint,
          kind: record.kind,
          stage: record.stage,
          httpStatus: record.httpStatus,
          upstreamCode: record.upstreamCode,
          requirementCode: record.requirementCode,
          workitemCode: record.workitemCode,
          durationMs: record.durationMs,
          idempotencyKeyPrefix: record.idempotencyKeyPrefix,
        },
      })
    }
    return {
      accepted: normalized.length - duplicates.length,
      duplicates,
    }
  })
}
