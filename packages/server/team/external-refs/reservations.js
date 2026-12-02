/**
 * 预占与冲突裁决。
 *
 * 预占（reserved）用于「先占位、落盘后转 active」；冲突用于两台客户端同时
 * 声明同一外部内容时的仲裁。
 */
import { appendAuditEvent } from '../audit.js'
import { ERROR_CODES, teamError } from '../errors.js'
import { linkFromRow } from './service.js'

function requireId(value, label = 'id') {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > 200) {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, `${label}格式无效`)
  }
  return text
}

function requireText(value, label, maxLength) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw teamError(400, ERROR_CODES.INVALID_INPUT, `${label}不能为空`)
  if (text.length > maxLength) {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, `${label}长度超过上限 ${maxLength}`)
  }
  return text
}

function audit(db, { action, row, actorUserId, actorAgentId, detail = {} }) {
  appendAuditEvent(db, {
    actorUserId: actorUserId || null,
    actorAgentId: actorAgentId || null,
    action,
    targetType: 'external_ref',
    targetId: row?.id || null,
    projectId: row?.project_id || null,
    result: 'success',
    detail: {
      namespace: row?.namespace || null,
      ref: row?.ref || null,
      taskUid: row?.task_uid || null,
      ...detail,
    },
  })
}

/** 列出同一 (namespace, ref) 上被多个任务同时声明的关联。 */
export function listExternalRefConflicts(db, { projectId } = {}) {
  const params = []
  let clause = ''
  if (projectId) {
    clause = 'AND project_id = ?'
    params.push(requireId(projectId, 'projectId'))
  }
  const rows = db
    .prepare(
      `SELECT * FROM task_external_ref
       WHERE state = 'conflict' ${clause}
       ORDER BY namespace, ref, updated_at DESC LIMIT 500`,
    )
    .all(...params)
  return rows.map(linkFromRow)
}

/**
 * 冲突裁决：保留一条关联并撤销同键的其他声明。
 * `action: 'keep'` 保留该行；`action: 'repoint'` 把它转到 `taskUid` 上。
 */
export function resolveExternalRefConflict(
  db,
  {
    id,
    action = 'keep',
    taskUid = null,
    taskKey = null,
    actorUserId = null,
    actorAgentId = null,
  } = {},
) {
  const linkId = requireId(id)
  const row = db.prepare(`SELECT * FROM task_external_ref WHERE id = ?`).get(linkId) || null
  if (!row) throw teamError(404, ERROR_CODES.NOT_FOUND, '外部关联不存在')
  if (row.state !== 'conflict') {
    throw teamError(409, ERROR_CODES.CONFLICT, '该关联不在冲突状态')
  }
  const target = action === 'repoint' ? requireText(taskUid, 'taskUid', 200) : row.task_uid
  const at = new Date().toISOString()
  const rivals = db
    .prepare(
      `SELECT * FROM task_external_ref
       WHERE namespace = ? AND ref = ? AND state = 'conflict' AND id <> ?`,
    )
    .all(row.namespace, row.ref, linkId)
  for (const rival of rivals) {
    db.prepare(`UPDATE task_external_ref SET state = 'revoked', updated_at = ? WHERE id = ?`).run(
      at,
      rival.id,
    )
    audit(db, {
      action: 'external_ref.revoke',
      row: rival,
      actorUserId,
      actorAgentId,
      detail: { reason: 'conflict_resolved' },
    })
  }
  db.prepare(
    `UPDATE task_external_ref SET state = 'active', task_uid = ?, task_key = ?, updated_at = ? WHERE id = ?`,
  ).run(target, taskKey ?? row.task_key, at, linkId)
  const updated = db.prepare(`SELECT * FROM task_external_ref WHERE id = ?`).get(linkId)
  audit(db, {
    action: 'external_ref.resolve',
    row: { ...row, task_uid: target },
    actorUserId,
    actorAgentId,
    detail: { action, revoked: rivals.length },
  })
  return { link: linkFromRow(updated), revoked: rivals.length }
}

/** 清理过期预占；返回释放数量。 */
export function sweepExpiredReservations(db, { now = new Date().toISOString() } = {}) {
  const rows =
    db
      .prepare(
        `SELECT * FROM task_external_ref
         WHERE state = 'reserved' AND reservation_expires_at IS NOT NULL AND reservation_expires_at <= ?`,
      )
      .all(now) || []
  for (const row of rows) {
    db.prepare(`UPDATE task_external_ref SET state = 'revoked', updated_at = ? WHERE id = ?`).run(
      now,
      row.id,
    )
    audit(db, { action: 'external_ref.expire', row, detail: { reason: 'ttl' } })
  }
  return { expired: rows.length }
}
