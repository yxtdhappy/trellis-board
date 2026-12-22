/**
 * 任务 ↔ 外部内容关联的派生层。
 *
 * 平台只认 `(namespace, ref)` 两个不透明字符串，不解释 provider 语义：
 * - 真源是 `task.json.meta.external = [{ namespace, ref, payload? }]`
 * - 本模块把文件事实派生到 `task_external_ref`，供查询、唯一性仲裁与审计使用
 * - 文件里没有 `meta.external` 字段时**不动数据库**，避免单文件覆盖全量状态
 */

const LIVE_STATES = ['reserved', 'active']

export function parseTaskJson(content) {
  if (!content) return null
  try {
    const parsed = JSON.parse(content)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * 返回 `null` 表示文件没有声明该字段（调用方不得据此撤销任何行）。
 * 返回数组表示文件显式声明（空数组表示有意清空）。
 */
export function externalEntriesOf(task) {
  const meta = task?.meta
  if (!meta || typeof meta !== 'object') return null
  const list = meta.external
  if (!Array.isArray(list)) return null
  const entries = []
  const seen = new Set()
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const namespace = String(item.namespace ?? '').trim()
    const ref = String(item.ref ?? '').trim()
    if (!namespace || !ref) continue
    const key = `${namespace}\u0000${ref}`
    if (seen.has(key)) continue
    seen.add(key)
    entries.push({ namespace, ref, payload: item.payload ?? {} })
  }
  return entries
}

export function taskUidOf(task) {
  const uid = String(task?.uid ?? '').trim()
  if (uid) return uid
  const id = String(task?.id ?? '').trim()
  return id ? `legacy:${id}` : null
}

function findLive(statements, namespace, ref) {
  return statements.findLiveExternalRef.get(namespace, ref) ?? null
}

function findAny(statements, taskUid, namespace, ref) {
  return statements.findAnyExternalRef.get(taskUid, namespace, ref) ?? null
}

export function createExternalRefStatements(db) {
  return {
    findLiveExternalRef: db.prepare(`
      SELECT * FROM task_external_ref
      WHERE namespace = ? AND ref = ? AND state IN ('reserved', 'active')
    `),
    findAnyExternalRef: db.prepare(`
      SELECT * FROM task_external_ref
      WHERE task_uid = ? AND namespace = ? AND ref = ?
      ORDER BY updated_at DESC LIMIT 1
    `),
    insertExternalRef: db.prepare(`
      INSERT INTO task_external_ref(
        id, task_uid, project_id, task_space_id, namespace, ref, state,
        task_key, payload_json, legacy, archived, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateExternalRef: db.prepare(`
      UPDATE task_external_ref
      SET state = ?, payload_json = ?, task_key = ?, legacy = ?, archived = ?, updated_at = ?
      WHERE id = ?
    `),
    updateExternalRefTaskUid: db.prepare(`
      UPDATE task_external_ref SET task_uid = ?, updated_at = ? WHERE id = ?
    `),
    revokeExternalRef: db.prepare(`
      UPDATE task_external_ref
      SET state = 'revoked', updated_at = ?
      WHERE id = ? AND state IN ('reserved', 'active')
    `),
    liveExternalRefsForTask: db.prepare(`
      SELECT * FROM task_external_ref
      WHERE task_uid = ? AND namespace = ? AND state IN ('reserved', 'active')
    `),
  }
}

let cachedStatements = null
function statementsFor(db) {
  if (!cachedStatements || cachedStatements.db !== db) {
    cachedStatements = { db, ...createExternalRefStatements(db) }
  }
  return cachedStatements
}

/**
 * 按一个 task.json 的最新内容派生关联。
 * @returns {{ changed: number, conflicts: number, revoked: number }}
 */
export function deriveTaskExternalRefs(
  db,
  { taskUid, projectId, taskSpaceId, taskKey = null, contentText, timestamp },
) {
  const task = parseTaskJson(contentText)
  if (!task) return { changed: 0, conflicts: 0, revoked: 0 }
  const uid = String(taskUid || '').trim() || taskUidOf(task)
  if (!uid) return { changed: 0, conflicts: 0, revoked: 0 }
  const entries = externalEntriesOf(task)
  if (entries === null) return { changed: 0, conflicts: 0, revoked: 0 }

  const statements = statementsFor(db)
  const legacy = uid.startsWith('legacy:') ? 1 : 0
  const archivedFlag = task.archived === true ? 1 : 0
  const at = timestamp ?? new Date().toISOString()
  let changed = 0
  let conflicts = 0
  let revoked = 0

  // 先撤销文件里已不存在的关联：live 唯一索引要求「一任务一 namespace 一行」，
  // 换 ref 的场景必须先撤旧行再写新行。
  const namespaces = [...new Set(entries.map((entry) => entry.namespace))]
  const keep = new Set(entries.map((entry) => `${entry.namespace}\u0000${entry.ref}`))
  for (const namespace of namespaces) {
    for (const row of statements.liveExternalRefsForTask.all(uid, namespace)) {
      if (keep.has(`${row.namespace}\u0000${row.ref}`)) continue
      statements.revokeExternalRef.run(at, row.id)
      revoked += 1
    }
  }

  for (const entry of entries) {
    const payloadJson = JSON.stringify(entry.payload ?? {})
    let live = findLive(statements, entry.namespace, entry.ref)
    if (live && live.task_uid !== uid && live.task_key && live.task_key === taskKey) {
      // 旧数据可能把 slug 写进 task_uid；同一 taskKey 视为同一任务，惰性改写。
      statements.updateExternalRefTaskUid.run(uid, at, live.id)
      live.task_uid = uid
    }
    if (live && live.task_uid === uid) {
      statements.updateExternalRef.run(
        'active',
        payloadJson,
        taskKey,
        legacy,
        archivedFlag,
        at,
        live.id,
      )
      changed += 1
      continue
    }
    if (live) {
      // 同一 (namespace, ref) 被两个任务声明：双方都标 conflict，交给人工裁决。
      if (live.state !== 'conflict') {
        statements.updateExternalRef.run(
          'conflict',
          live.payload_json,
          live.task_key,
          live.legacy,
          live.archived,
          at,
          live.id,
        )
        conflicts += 1
      }
      const existing = findAny(statements, uid, entry.namespace, entry.ref)
      if (existing) {
        if (existing.state !== 'conflict') {
          statements.updateExternalRef.run(
            'conflict',
            payloadJson,
            taskKey,
            legacy,
            archivedFlag,
            at,
            existing.id,
          )
          conflicts += 1
        }
        continue
      }
      statements.insertExternalRef.run(
        `${uid}:${entry.namespace}:${entry.ref}`,
        uid,
        projectId,
        taskSpaceId,
        entry.namespace,
        entry.ref,
        'conflict',
        taskKey,
        payloadJson,
        legacy,
        archivedFlag,
        at,
        at,
      )
      conflicts += 1
      continue
    }
    const existing = findAny(statements, uid, entry.namespace, entry.ref)
    if (existing) {
      statements.updateExternalRef.run(
        'active',
        payloadJson,
        taskKey,
        legacy,
        archivedFlag,
        at,
        existing.id,
      )
      changed += 1
      continue
    }
    statements.insertExternalRef.run(
      `${uid}:${entry.namespace}:${entry.ref}`,
      uid,
      projectId,
      taskSpaceId,
      entry.namespace,
      entry.ref,
      'active',
      taskKey,
      payloadJson,
      legacy,
      archivedFlag,
      at,
      at,
    )
    changed += 1
  }

  return { changed, conflicts, revoked }
}

/** 任务文件被删除：撤销该任务所有活动关联。 */
export function revokeTaskExternalRefs(db, { taskUid, taskKey = null, timestamp }) {
  const uid = String(taskUid || '').trim()
  const key = String(taskKey || '').trim()
  if (!uid && !key) return { revoked: 0 }
  const statements = statementsFor(db)
  const rows = key
    ? db
        .prepare(
          `SELECT * FROM task_external_ref
           WHERE (task_uid = ? OR task_key = ?) AND state IN ('reserved', 'active')`,
        )
        .all(uid || '\u0000', key)
    : db
        .prepare(
          `SELECT * FROM task_external_ref WHERE task_uid = ? AND state IN ('reserved', 'active')`,
        )
        .all(uid)
  const at = timestamp ?? new Date().toISOString()
  let revoked = 0
  for (const row of rows) {
    statements.revokeExternalRef.run(at, row.id)
    revoked += 1
  }
  return { revoked }
}

export { LIVE_STATES }
