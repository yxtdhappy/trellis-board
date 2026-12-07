import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ERROR_CODES, appError } from './protocol.js'

/**
 * 插件第三方会话缓存。
 *
 * 设计前提：WitOps token 12h、无 refresh、单会话、logout 吊销全部。
 * 因此这里只做三件事：存放 token、按用户/插件隔离、拒绝同一账号被别人占用。
 * 不存密码；本机 host 可选把 token 持久化到 `local-sessions.json`。
 */

export const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000
export const DEFAULT_MAX_SESSIONS = 2_000
const SWEEP_INTERVAL_MS = 60_000

export function maskAccount(account) {
  const text = String(account ?? '').trim()
  if (!text) return ''
  if (text.length <= 3) return `${text[0]}**`
  if (text.length <= 6) return `${text.slice(0, 1)}***${text.slice(-1)}`
  return `${text.slice(0, 2)}***${text.slice(-2)}`
}

function accountKeyOf(pluginId, account) {
  return `${pluginId}\u0000${String(account ?? '')
    .trim()
    .toLowerCase()}`
}

function sessionError(code, message, httpStatus, details) {
  const error = appError(code, message, details ? { details } : undefined)
  if (httpStatus) error.httpStatus = httpStatus
  return error
}

export function createSessionStore({
  db = null,
  now = () => Date.now(),
  ttlMs = DEFAULT_SESSION_TTL_MS,
  maxEntries = DEFAULT_MAX_SESSIONS,
  sweepIntervalMs = SWEEP_INTERVAL_MS,
  persistFile = null,
  audit = () => {},
} = {}) {
  /** handle -> entry */
  const byHandle = new Map()
  /** `${userId}\u0000${pluginId}` -> handle */
  const byUser = new Map()
  /** `${pluginId}\u0000${accountKey}` -> { userId, handle } */
  const byAccount = new Map()

  const userKey = (userId, pluginId) => `${userId}\u0000${pluginId}`

  function displayNameOf(userId) {
    const row = db
      ?.prepare('SELECT display_name FROM user_account WHERE id = ?')
      .get(String(userId))
    return row?.display_name ?? null
  }

  function persist() {
    if (!persistFile) return
    const document = {
      version: 1,
      sessions: [...byHandle.values()].map((entry) => ({ ...entry })),
    }
    try {
      fs.mkdirSync(path.dirname(persistFile), { recursive: true })
      const temporary = `${persistFile}.${process.pid}.tmp`
      fs.writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
      fs.renameSync(temporary, persistFile)
      if (process.platform !== 'win32') fs.chmodSync(persistFile, 0o600)
    } catch {
      // 持久化失败不能影响当前请求；下一次 create/revoke 会再试。
    }
  }

  function load() {
    if (!persistFile || !fs.existsSync(persistFile)) return
    let document = null
    try {
      document = JSON.parse(fs.readFileSync(persistFile, 'utf8'))
    } catch {
      return
    }
    const rows = Array.isArray(document?.sessions) ? document.sessions : []
    const stamp = now()
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const handle = String(row.handle ?? '')
      const userId = String(row.userId ?? '')
      const pluginId = String(row.pluginId ?? '')
      const token = String(row.token ?? '')
      const expiresAt = Number(row.expiresAt)
      if (!handle || !userId || !pluginId || !token || !Number.isFinite(expiresAt)) continue
      if (expiresAt <= stamp) continue
      const entry = {
        handle,
        userId,
        pluginId,
        token,
        account: String(row.account ?? ''),
        witopsUserId: row.witopsUserId ?? null,
        createdAt: Number(row.createdAt) || stamp,
        lastSeenAt: Number(row.lastSeenAt) || stamp,
        expiresAt,
      }
      byHandle.set(entry.handle, entry)
      byUser.set(userKey(entry.userId, entry.pluginId), entry.handle)
      if (entry.account) {
        byAccount.set(accountKeyOf(entry.pluginId, entry.account), {
          userId: entry.userId,
          handle: entry.handle,
        })
      }
    }
  }

  function drop(entry, reason) {
    byHandle.delete(entry.handle)
    if (byUser.get(userKey(entry.userId, entry.pluginId)) === entry.handle) {
      byUser.delete(userKey(entry.userId, entry.pluginId))
    }
    const claim = byAccount.get(accountKeyOf(entry.pluginId, entry.account))
    if (claim?.handle === entry.handle) {
      byAccount.delete(accountKeyOf(entry.pluginId, entry.account))
    }
    if (reason) {
      audit(entry.pluginId, 'session.close', {
        userId: entry.userId,
        account: maskAccount(entry.account),
        reason,
      })
    }
    persist()
  }

  function evictIfNeeded() {
    if (byHandle.size < maxEntries) return
    const ordered = [...byHandle.values()].sort((left, right) => left.expiresAt - right.expiresAt)
    const overflow = byHandle.size - maxEntries + 1
    for (const entry of ordered.slice(0, overflow)) {
      drop(entry, 'evicted')
    }
  }

  function sweep() {
    const stamp = now()
    let removed = 0
    for (const entry of [...byHandle.values()]) {
      if (entry.expiresAt <= stamp) {
        drop(entry, 'expired')
        removed += 1
      }
    }
    return removed
  }

  const timer = setInterval(sweep, sweepIntervalMs)
  timer.unref?.()

  /**
   * 建立会话。同一 WitOps 账号被另一个用户占用时直接拒绝，不做“抢占”。
   */
  function create({ userId, pluginId, token, account, witopsUserId = null }) {
    const id = String(userId)
    const pid = String(pluginId)
    const tokenText = String(token ?? '')
    if (!id || !pid) throw sessionError(ERROR_CODES.NOT_FOUND, '会话缺少用户或插件', 400)
    if (!tokenText) throw sessionError(ERROR_CODES.NOT_FOUND, '会话缺少访问令牌', 400)

    const accountKey = accountKeyOf(pid, account)
    const claim = byAccount.get(accountKey)
    if (claim && claim.userId !== id) {
      audit(pid, 'session.conflict', {
        userId: id,
        account: maskAccount(account),
        occupiedBy: claim.userId,
      })
      throw sessionError(ERROR_CODES.PERMISSION_DENIED, '该账号已被其他用户使用', 409, {
        displayName: displayNameOf(claim.userId),
      })
    }

    const previous = byUser.get(userKey(id, pid))
    if (previous && byHandle.has(previous)) drop(byHandle.get(previous), 'replaced')

    evictIfNeeded()
    const stamp = now()
    const entry = {
      handle: crypto.randomUUID(),
      userId: id,
      pluginId: pid,
      token: tokenText,
      account: String(account ?? ''),
      witopsUserId,
      createdAt: stamp,
      lastSeenAt: stamp,
      expiresAt: stamp + ttlMs,
    }
    byHandle.set(entry.handle, entry)
    byUser.set(userKey(id, pid), entry.handle)
    if (entry.account) {
      byAccount.set(accountKeyOf(pid, entry.account), {
        userId: id,
        handle: entry.handle,
      })
    }
    audit(pid, 'session.open', {
      userId: id,
      account: maskAccount(entry.account),
      expiresAt: new Date(entry.expiresAt).toISOString(),
    })
    persist()
    return publicSession(entry)
  }

  function publicSession(entry) {
    return {
      handle: entry.handle,
      userId: entry.userId,
      pluginId: entry.pluginId,
      account: entry.account,
      expiresAt: new Date(entry.expiresAt).toISOString(),
      createdAt: new Date(entry.createdAt).toISOString(),
    }
  }

  /**
   * 校验 handle 属于该用户与该插件。不匹配一律返回 null（不泄露别人是否在线）。
   */
  function resolve({ handle, userId, pluginId }) {
    const entry = byHandle.get(String(handle ?? ''))
    if (!entry) return null
    if (entry.userId !== String(userId) || entry.pluginId !== String(pluginId)) return null
    if (entry.expiresAt <= now()) {
      drop(entry, 'expired')
      return null
    }
    entry.lastSeenAt = now()
    return entry
  }

  function revoke({ handle, reason = 'logout' }) {
    const entry = byHandle.get(String(handle ?? ''))
    if (!entry) return false
    drop(entry, reason)
    return true
  }

  function revokeUser(userId, pluginId, { reason = 'admin' } = {}) {
    const handle = byUser.get(userKey(String(userId), String(pluginId)))
    if (!handle) return false
    const entry = byHandle.get(handle)
    if (entry) drop(entry, reason)
    return true
  }

  /** 仅宿主内部使用：取原始条目（含 token），用于转发请求时携带凭据。 */
  function entryOf(userId, pluginId) {
    const handle = byUser.get(userKey(String(userId), String(pluginId)))
    const entry = handle ? byHandle.get(handle) : null
    if (!entry) return null
    if (entry.expiresAt <= now()) {
      drop(entry, 'expired')
      return null
    }
    entry.lastSeenAt = now()
    return entry
  }

  function statusOf(userId, pluginId) {
    const handle = byUser.get(userKey(String(userId), String(pluginId)))
    const entry = handle ? byHandle.get(handle) : null
    if (!entry || entry.expiresAt <= now()) {
      if (entry) drop(entry, 'expired')
      return null
    }
    return publicSession(entry)
  }

  function listOnline({ pluginId = null } = {}) {
    const stamp = now()
    return [...byHandle.values()]
      .filter((entry) => entry.expiresAt > stamp)
      .filter((entry) => (pluginId ? entry.pluginId === String(pluginId) : true))
      .map((entry) => ({
        userId: entry.userId,
        pluginId: entry.pluginId,
        account: maskAccount(entry.account),
        createdAt: new Date(entry.createdAt).toISOString(),
        lastSeenAt: new Date(entry.lastSeenAt).toISOString(),
        expiresAt: new Date(entry.expiresAt).toISOString(),
      }))
  }

  function size() {
    return byHandle.size
  }

  function stop() {
    clearInterval(timer)
    byHandle.clear()
    byUser.clear()
    byAccount.clear()
  }

  load()

  return {
    create,
    entryOf,
    resolve,
    revoke,
    revokeUser,
    statusOf,
    listOnline,
    sweep,
    size,
    stop,
  }
}
