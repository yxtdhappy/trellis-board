import { withTransaction } from '../database.js'
import { appError, ERROR_CODES } from './protocol.js'

const ACTIVE_RUN_STATUSES = ['queued', 'starting', 'running']
export const STORE_QUOTA_BYTES = 5 * 1024 * 1024
export const STORE_QUOTA_KEYS = 1000

function encode(value) {
  return JSON.stringify(value ?? null)
}

function decode(value) {
  if (value == null) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

/**
 * plugin_state / plugin_run / plugin_audit 的唯一访问层。
 * 所有 key 在存储时加 `<pluginId>:` 前缀，避免插件之间互相覆盖。
 */
export function createPluginStore({
  db,
  now = () => new Date().toISOString(),
  quotaBytes = STORE_QUOTA_BYTES,
  quotaKeys = STORE_QUOTA_KEYS,
}) {
  const stateKey = (pluginId, key) => `${pluginId}:${key}`

  function getState(pluginId, key) {
    const row = db
      .prepare(`
      SELECT value
      FROM plugin_state
      WHERE plugin_id = ? AND key = ?
    `)
      .get(pluginId, stateKey(pluginId, key))
    return row ? decode(row.value) : null
  }

  function usage(pluginId) {
    const row = db
      .prepare(`
      SELECT COUNT(*) AS keys, COALESCE(SUM(LENGTH(CAST(value AS BLOB))), 0) AS bytes
      FROM plugin_state
      WHERE plugin_id = ?
    `)
      .get(pluginId)
    return { keys: Number(row?.keys ?? 0), bytes: Number(row?.bytes ?? 0) }
  }

  function assertQuota(pluginId, storedKey, encoded) {
    const existing = db
      .prepare(
        'SELECT LENGTH(CAST(value AS BLOB)) AS bytes FROM plugin_state WHERE plugin_id = ? AND key = ?',
      )
      .get(pluginId, storedKey)
    const delta = Buffer.byteLength(encoded, 'utf8') - Number(existing?.bytes ?? 0)
    if (delta <= 0) return
    const current = usage(pluginId)
    if (!existing && current.keys + 1 > quotaKeys) {
      throw appError(
        ERROR_CODES.STORE_QUOTA_EXCEEDED,
        `插件 ${pluginId} 的 store 键数超过配额 ${quotaKeys}`,
        { pluginId, keys: current.keys, quotaKeys },
      )
    }
    if (current.bytes + delta > quotaBytes) {
      throw appError(
        ERROR_CODES.STORE_QUOTA_EXCEEDED,
        `插件 ${pluginId} 的 store 容量超过配额 ${quotaBytes} 字节`,
        { pluginId, bytes: current.bytes, delta, quotaBytes },
      )
    }
  }

  function setState(pluginId, key, value) {
    const storedKey = stateKey(pluginId, key)
    const encoded = encode(value)
    assertQuota(pluginId, storedKey, encoded)
    db.prepare(`
      INSERT INTO plugin_state(plugin_id, key, value, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(plugin_id, key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `).run(pluginId, storedKey, encoded, now())
    return value
  }

  function deleteState(pluginId, key) {
    const result = db
      .prepare(`
      DELETE FROM plugin_state
      WHERE plugin_id = ? AND key = ?
    `)
      .run(pluginId, stateKey(pluginId, key))
    return result.changes > 0
  }

  function listState(pluginId, prefix = '') {
    const scopedPrefix = stateKey(pluginId, prefix)
    const rows = db
      .prepare(`
      SELECT key, value, updated_at
      FROM plugin_state
      WHERE plugin_id = ? AND key LIKE ?
      ORDER BY key
    `)
      .all(pluginId, `${scopedPrefix}%`)
    return rows.map((row) => ({
      key: row.key.slice(pluginId.length + 1),
      value: decode(row.value),
      updatedAt: row.updated_at,
    }))
  }

  function clearState(pluginId) {
    const result = db.prepare('DELETE FROM plugin_state WHERE plugin_id = ?').run(pluginId)
    return result.changes
  }

  function getManifest(pluginId) {
    return getState(pluginId, '__manifest')
  }

  function setManifest(pluginId, manifest) {
    return setState(pluginId, '__manifest', manifest)
  }

  function audit(pluginId, kind, detail = null, { version = null, at = now() } = {}) {
    db.prepare(`
      INSERT INTO plugin_audit(plugin_id, plugin_version, kind, detail, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(pluginId, version, kind, detail == null ? null : encode(detail), at)
  }

  function listAudit(pluginId, { limit = 100 } = {}) {
    const rows = db
      .prepare(`
      SELECT id, plugin_id, plugin_version, kind, detail, created_at
      FROM plugin_audit
      WHERE plugin_id = ?
      ORDER BY id DESC
      LIMIT ?
    `)
      .all(pluginId, Math.max(1, Math.min(1000, Number(limit) || 100)))
    return rows.map((row) => ({
      id: row.id,
      pluginId: row.plugin_id,
      pluginVersion: row.plugin_version,
      kind: row.kind,
      detail: decode(row.detail),
      createdAt: row.created_at,
    }))
  }

  function createRun({
    runId,
    pluginId,
    pluginVersion = null,
    taskKey = null,
    status = 'queued',
    request = null,
    startedAt = now(),
    userId = null,
    teamId = null,
  }) {
    db.prepare(`
      INSERT INTO plugin_run(
        run_id, plugin_id, plugin_version, task_key, status, request, result,
        started_at, finished_at, user_id, team_id
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)
    `).run(
      runId,
      pluginId,
      pluginVersion,
      taskKey,
      status,
      encode(request),
      startedAt,
      userId == null ? null : String(userId),
      teamId == null ? null : String(teamId),
    )
    return getRun(runId)
  }

  function startRun({
    pluginId,
    pluginVersion = null,
    taskKey,
    request = null,
    status = 'running',
    userId = null,
    teamId = null,
  }) {
    if (!pluginId) throw new Error('startRun 缺少 pluginId')
    if (!taskKey) throw new Error('startRun 缺少 taskKey')
    return withTransaction(db, () => {
      const active = findActiveRun(pluginId, taskKey)
      if (active) return { run: active, started: false }
      const attempt = nextAttempt(pluginId, taskKey)
      const runId = `${pluginId}:${taskKey}:${attempt}`
      const run = createRun({
        runId,
        pluginId,
        pluginVersion,
        taskKey,
        status,
        request,
        userId,
        teamId,
      })
      return { run, started: true }
    })
  }

  function finishRun(runId, { status = 'succeeded', result = null, finishedAt = now() } = {}) {
    return updateRun(runId, { status, result, finishedAt })
  }

  function getRun(runId) {
    const row = db
      .prepare(`
      SELECT *
      FROM plugin_run
      WHERE run_id = ?
    `)
      .get(runId)
    return row ? toRun(row) : null
  }

  function updateRun(runId, patch) {
    const current = getRun(runId)
    if (!current) return null
    const status = patch.status ?? current.status
    const result =
      patch.result !== undefined
        ? encode(patch.result)
        : current.result == null
          ? null
          : encode(current.result)
    const finishedAt =
      patch.finishedAt !== undefined
        ? patch.finishedAt
        : ACTIVE_RUN_STATUSES.includes(status)
          ? null
          : now()
    db.prepare(`
      UPDATE plugin_run
      SET status = ?, result = ?, finished_at = ?
      WHERE run_id = ?
    `).run(status, result, finishedAt, runId)
    return getRun(runId)
  }

  function listRuns({ pluginId, taskKey = null, limit = 50 } = {}) {
    const rows = taskKey
      ? db
          .prepare(`
          SELECT *
          FROM plugin_run
          WHERE plugin_id = ? AND task_key = ?
          ORDER BY started_at DESC, run_id DESC
          LIMIT ?
        `)
          .all(pluginId, taskKey, Math.max(1, Math.min(500, Number(limit) || 50)))
      : db
          .prepare(`
          SELECT *
          FROM plugin_run
          WHERE plugin_id = ?
          ORDER BY started_at DESC, run_id DESC
          LIMIT ?
        `)
          .all(pluginId, Math.max(1, Math.min(500, Number(limit) || 50)))
    return rows.map(toRun)
  }

  function findActiveRun(pluginId, taskKey) {
    const row = db
      .prepare(`
      SELECT *
      FROM plugin_run
      WHERE plugin_id = ? AND task_key = ? AND status IN ('queued', 'starting', 'running')
      ORDER BY started_at DESC
      LIMIT 1
    `)
      .get(pluginId, taskKey)
    return row ? toRun(row) : null
  }

  function nextAttempt(pluginId, taskKey) {
    const row = db
      .prepare(`
      SELECT COUNT(*) AS count
      FROM plugin_run
      WHERE plugin_id = ? AND task_key = ?
    `)
      .get(pluginId, taskKey)
    return Number(row?.count || 0) + 1
  }

  function failActiveRuns(pluginId, reason = '插件停止，run 已中断') {
    const at = now()
    const rows = db
      .prepare(`
      SELECT run_id
      FROM plugin_run
      WHERE plugin_id = ? AND status IN ('queued', 'starting', 'running')
    `)
      .all(pluginId)
    for (const row of rows) {
      db.prepare(`
        UPDATE plugin_run
        SET status = 'failed', result = ?, finished_at = ?
        WHERE run_id = ?
      `).run(encode({ error: reason }), at, row.run_id)
    }
    return rows.length
  }

  function failInterruptedRuns(reason = '宿主重启，run 已中断') {
    const at = now()
    return withTransaction(db, () => {
      const rows = db
        .prepare(`
        SELECT run_id
        FROM plugin_run
        WHERE status IN ('queued', 'starting', 'running')
      `)
        .all()
      for (const row of rows) {
        db.prepare(`
          UPDATE plugin_run
          SET status = 'failed', result = ?, finished_at = ?
          WHERE run_id = ?
        `).run(encode({ error: reason }), at, row.run_id)
      }
      return rows.length
    })
  }

  function toRun(row) {
    return {
      runId: row.run_id,
      pluginId: row.plugin_id,
      pluginVersion: row.plugin_version,
      taskKey: row.task_key,
      status: row.status,
      request: decode(row.request),
      result: decode(row.result),
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    }
  }

  return {
    getState,
    setState,
    deleteState,
    listState,
    clearState,
    getManifest,
    setManifest,
    audit,
    listAudit,
    createRun,
    startRun,
    finishRun,
    failActiveRuns,
    getRun,
    updateRun,
    listRuns,
    findActiveRun,
    nextAttempt,
    failInterruptedRuns,
  }
}
