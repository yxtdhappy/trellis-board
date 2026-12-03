/**
 * 任务 ↔ 外部内容关联的写入与仲裁层。
 *
 * 平台不解释 provider 语义：`namespace` 与 `ref` 都是不透明字符串，
 * 本模块只保证唯一性、归属、状态机与审计。
 */
import crypto from 'node:crypto'
import { appendAuditEvent } from '../audit.js'
import { ERROR_CODES, teamError } from '../errors.js'

export const RESERVATION_TTL_MS = 10 * 60 * 1000
export const MAX_NAMESPACE_LENGTH = 120
export const MAX_REF_LENGTH = 200
export const MAX_PAYLOAD_BYTES = 8 * 1024

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

function requireText(value, label, maxLength) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw teamError(400, ERROR_CODES.INVALID_INPUT, `${label}不能为空`)
  if (text.length > maxLength) {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, `${label}长度超过上限 ${maxLength}`)
  }
  if (CONTROL_CHARS.test(text)) {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, `${label}包含非法字符`)
  }
  return text
}

export function normalizeExternalKey({ namespace, ref } = {}) {
  return {
    namespace: requireText(namespace, 'namespace', MAX_NAMESPACE_LENGTH),
    ref: requireText(ref, 'ref', MAX_REF_LENGTH),
  }
}

function normalizePayload(payload) {
  if (payload == null) return '{}'
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, 'payload 必须是对象')
  }
  const text = JSON.stringify(payload)
  if (Buffer.byteLength(text, 'utf8') > MAX_PAYLOAD_BYTES) {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, 'payload 超过 8KB 上限')
  }
  return text
}

function requireId(value, label = 'id') {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > 200) {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, `${label}格式无效`)
  }
  return text
}

export function linkFromRow(row) {
  if (!row) return null
  let payload = {}
  try {
    payload = JSON.parse(row.payload_json || '{}')
  } catch {
    payload = {}
  }
  return {
    id: row.id,
    taskUid: row.task_uid,
    projectId: row.project_id,
    taskSpaceId: row.task_space_id,
    namespace: row.namespace,
    ref: row.ref,
    state: row.state,
    taskKey: row.task_key || null,
    payload,
    reservationId: row.reservation_id || null,
    reservationExpiresAt: row.reservation_expires_at || null,
    ownerPluginId: row.owner_plugin_id || null,
    legacy: Boolean(row.legacy),
    archived: Boolean(row.archived),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function holderDetails(row) {
  return {
    namespace: row.namespace,
    ref: row.ref,
    taskUid: row.task_uid,
    projectId: row.project_id,
    taskSpaceId: row.task_space_id,
    taskKey: row.task_key || null,
    state: row.state,
  }
}

export function conflictError(row) {
  return teamError(409, ERROR_CODES.EXTERNAL_REF_CONFLICT, '该外部内容已被其他任务关联', {
    details: { holder: holderDetails(row) },
    recoverable: true,
  })
}

export function findExternalRef(db, key) {
  const { namespace, ref } = normalizeExternalKey(key)
  const row =
    db
      .prepare(
        `SELECT * FROM task_external_ref
         WHERE namespace = ? AND ref = ? AND state IN ('reserved', 'active')`,
      )
      .get(namespace, ref) || null
  return linkFromRow(row)
}

export function listExternalRefs(db, { projectId, namespace, taskUid, state } = {}) {
  const where = []
  const params = []
  if (projectId) {
    where.push('project_id = ?')
    params.push(requireId(projectId, 'projectId'))
  }
  if (namespace) {
    where.push('namespace = ?')
    params.push(requireText(namespace, 'namespace', MAX_NAMESPACE_LENGTH))
  }
  if (taskUid) {
    where.push('task_uid = ?')
    params.push(String(taskUid).trim())
  }
  const states = String(state || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  if (states.length > 0) {
    const allowed = new Set(['reserved', 'active', 'conflict', 'revoked'])
    for (const item of states) {
      if (!allowed.has(item)) throw teamError(400, ERROR_CODES.INVALID_INPUT, 'state 取值无效')
    }
    where.push(`state IN (${states.map(() => '?').join(', ')})`)
    params.push(...states)
  } else {
    where.push(`state IN ('reserved', 'active', 'conflict')`)
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const rows = db
    .prepare(`SELECT * FROM task_external_ref ${clause} ORDER BY updated_at DESC LIMIT 500`)
    .all(...params)
  return rows.map(linkFromRow)
}

function audit(db, { action, row, actorUserId, actorAgentId, result = 'success', detail = {} }) {
  appendAuditEvent(db, {
    actorUserId: actorUserId || null,
    actorAgentId: actorAgentId || null,
    action,
    targetType: 'external_ref',
    targetId: row?.id || null,
    projectId: row?.project_id || null,
    result,
    detail: {
      namespace: row?.namespace || null,
      ref: row?.ref || null,
      taskUid: row?.task_uid || null,
      ...detail,
    },
  })
}

function readLive(statements, namespace, ref) {
  return statements.findLiveExternalRef.get(namespace, ref) ?? null
}

/**
 * 认领一条外部内容。
 *
 * - 同一任务重复认领是幂等的（会把 payload 与 task_key 更新到最新）
 * - 被其他任务持有时抛 409 EXTERNAL_REF_CONFLICT，details.holder 给出持有方
 * - `ttlSeconds` 存在时先落 `reserved`，由派生层确认后转 `active`
 */
export function claimExternalRef(
  db,
  {
    namespace,
    ref,
    projectId,
    taskSpaceId = '',
    taskUid,
    taskKey = null,
    payload = null,
    ownerPluginId = null,
    ttlSeconds = null,
    archived = false,
    actorUserId = null,
    actorAgentId = null,
    allowedNamespaces = null,
  } = {},
) {
  const key = normalizeExternalKey({ namespace, ref })
  if (allowedNamespaces && !allowedNamespaces.includes(key.namespace)) {
    throw teamError(403, ERROR_CODES.FORBIDDEN, `插件无权操作命名空间 ${key.namespace}`)
  }
  const uid = requireText(taskUid, 'taskUid', 200)
  const project = requireId(projectId, 'projectId')
  const payloadJson = normalizePayload(payload)
  const reservationTtl =
    ttlSeconds == null ? null : Math.min(Math.max(Number(ttlSeconds) || 0, 1), 24 * 3600)
  const now = new Date()
  const at = now.toISOString()
  const expiresAt =
    reservationTtl == null ? null : new Date(now.getTime() + reservationTtl * 1000).toISOString()
  const statements = {
    findLiveExternalRef: db.prepare(
      `SELECT * FROM task_external_ref WHERE namespace = ? AND ref = ? AND state IN ('reserved', 'active')`,
    ),
    findLiveForTask: db.prepare(
      `SELECT * FROM task_external_ref WHERE task_uid = ? AND namespace = ? AND state IN ('reserved', 'active')`,
    ),
  }

  const found = readLive(statements, key.namespace, key.ref)
  // 过期预占视为无人持有，直接回收，避免 TTL 到期后还要等清理任务。
  const expired =
    found &&
    found.state === 'reserved' &&
    found.reservation_expires_at &&
    found.reservation_expires_at <= at
  if (expired) {
    db.prepare(`UPDATE task_external_ref SET state = 'revoked', updated_at = ? WHERE id = ?`).run(
      at,
      found.id,
    )
    audit(db, { action: 'external_ref.expire', row: found, detail: { reason: 'ttl' } })
  }
  const existing = expired ? null : found
  if (existing && existing.task_uid !== uid) {
    // 旧数据可能把 slug 写进 task_uid；同一 taskKey 视为同一任务，惰性改写。
    const sameTask = taskKey && existing.task_key && existing.task_key === taskKey
    if (!sameTask) throw conflictError(existing)
    db.prepare(`UPDATE task_external_ref SET task_uid = ?, updated_at = ? WHERE id = ?`).run(
      uid,
      at,
      existing.id,
    )
    existing.task_uid = uid
  }

  const state = reservationTtl == null ? 'active' : 'reserved'
  const archivedFlag = archived ? 1 : 0
  if (existing) {
    db.prepare(
      `UPDATE task_external_ref
       SET state = ?, payload_json = ?, task_key = ?, archived = ?, reservation_id = ?, reservation_expires_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      state,
      payloadJson,
      taskKey,
      archivedFlag,
      reservationTtl == null ? null : crypto.randomUUID(),
      expiresAt,
      at,
      existing.id,
    )
    const row = db.prepare(`SELECT * FROM task_external_ref WHERE id = ?`).get(existing.id)
    audit(db, {
      action: 'external_ref.claim',
      row,
      actorUserId,
      actorAgentId,
      detail: { created: false },
    })
    return { link: linkFromRow(row), created: false }
  }

  // 同一任务在同一 namespace 下只能有一条 live 关联：换 ref 时先撤旧行。
  const previous = statements.findLiveForTask.get(uid, key.namespace)
  if (previous) {
    db.prepare(
      `UPDATE task_external_ref SET state = 'revoked', updated_at = ? WHERE id = ? AND state IN ('reserved', 'active')`,
    ).run(at, previous.id)
    audit(db, {
      action: 'external_ref.revoke',
      row: previous,
      actorUserId,
      actorAgentId,
      detail: { reason: 'replaced' },
    })
  }

  const id = crypto.randomUUID()
  try {
    db.prepare(
      `INSERT INTO task_external_ref(
         id, task_uid, project_id, task_space_id, namespace, ref, state,
         task_key, payload_json, reservation_id, reservation_expires_at,
         owner_plugin_id, legacy, archived, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    ).run(
      id,
      uid,
      project,
      String(taskSpaceId || ''),
      key.namespace,
      key.ref,
      state,
      taskKey,
      payloadJson,
      reservationTtl == null ? null : crypto.randomUUID(),
      expiresAt,
      ownerPluginId,
      archivedFlag,
      at,
      at,
    )
  } catch (error) {
    if (/UNIQUE constraint failed/i.test(String(error?.message || ''))) {
      const winner = readLive(statements, key.namespace, key.ref)
      if (winner && winner.task_uid !== uid) throw conflictError(winner)
      const row = winner ?? null
      return { link: linkFromRow(row), created: false }
    }
    throw error
  }
  const row = db.prepare(`SELECT * FROM task_external_ref WHERE id = ?`).get(id)
  audit(db, {
    action: 'external_ref.claim',
    row,
    actorUserId,
    actorAgentId,
    detail: { created: true },
  })
  return { link: linkFromRow(row), created: true }
}

/** 解绑：撤销一条关联（active/reserved/conflict 都可撤）。 */
export function unbindExternalRef(db, { id, actorUserId = null, actorAgentId = null } = {}) {
  const linkId = requireId(id)
  const row = db.prepare(`SELECT * FROM task_external_ref WHERE id = ?`).get(linkId) || null
  if (!row) throw teamError(404, ERROR_CODES.NOT_FOUND, '外部关联不存在')
  if (row.state === 'revoked') return { unbound: false, link: linkFromRow(row) }
  db.prepare(`UPDATE task_external_ref SET state = 'revoked', updated_at = ? WHERE id = ?`).run(
    new Date().toISOString(),
    linkId,
  )
  audit(db, {
    action: 'external_ref.unbind',
    row,
    actorUserId,
    actorAgentId,
    detail: { fromState: row.state },
  })
  const updated = db.prepare(`SELECT * FROM task_external_ref WHERE id = ?`).get(linkId)
  return { unbound: true, link: linkFromRow(updated) }
}

/** 改指：把关联转移到另一个任务身份上（冲突裁决的主路径）。 */
export function repointExternalRef(
  db,
  {
    id,
    taskUid,
    taskKey = null,
    projectId = null,
    taskSpaceId = null,
    actorUserId = null,
    actorAgentId = null,
  } = {},
) {
  const linkId = requireId(id)
  const uid = requireText(taskUid, 'taskUid', 200)
  const row = db.prepare(`SELECT * FROM task_external_ref WHERE id = ?`).get(linkId) || null
  if (!row) throw teamError(404, ERROR_CODES.NOT_FOUND, '外部关联不存在')
  if (row.state === 'revoked') {
    throw teamError(409, ERROR_CODES.CONFLICT, '已撤销的关联不能改指')
  }
  if (row.task_uid === uid) return { repointed: false, link: linkFromRow(row) }

  const squatter =
    db
      .prepare(
        `SELECT * FROM task_external_ref
         WHERE task_uid = ? AND namespace = ? AND state IN ('reserved', 'active') AND id <> ?`,
      )
      .get(uid, row.namespace, linkId) || null
  if (squatter) {
    throw teamError(409, ERROR_CODES.CONFLICT, '目标任务在该命名空间下已有其他外部关联', {
      details: { existing: holderDetails(squatter) },
    })
  }

  db.prepare(
    `UPDATE task_external_ref
     SET task_uid = ?, task_key = ?, project_id = ?, task_space_id = ?, state = 'active', updated_at = ?
     WHERE id = ?`,
  ).run(
    uid,
    taskKey,
    projectId || row.project_id,
    taskSpaceId == null ? row.task_space_id : String(taskSpaceId),
    new Date().toISOString(),
    linkId,
  )
  audit(db, {
    action: 'external_ref.repoint',
    row: { ...row, task_uid: uid },
    actorUserId,
    actorAgentId,
    detail: { fromTaskUid: row.task_uid, toTaskUid: uid },
  })
  const updated = db.prepare(`SELECT * FROM task_external_ref WHERE id = ?`).get(linkId)
  return { repointed: true, link: linkFromRow(updated) }
}

/** 释放预占（只对 reserved 生效，幂等）。 */
export function releaseExternalRef(
  db,
  { reservationId, actorUserId = null, actorAgentId = null } = {},
) {
  const id = requireId(reservationId, 'reservationId')
  const row =
    db
      .prepare(`SELECT * FROM task_external_ref WHERE reservation_id = ? AND state = 'reserved'`)
      .get(id) || null
  if (!row) return { released: false }
  db.prepare(`UPDATE task_external_ref SET state = 'revoked', updated_at = ? WHERE id = ?`).run(
    new Date().toISOString(),
    row.id,
  )
  audit(db, { action: 'external_ref.release', row, actorUserId, actorAgentId })
  return { released: true, link: linkFromRow(row) }
}
