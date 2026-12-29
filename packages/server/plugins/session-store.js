import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ERROR_CODES, appError } from './protocol.js'

/**
 * 插件第三方会话缓存。
 *
 * 两种存储模式：
 * - 默认（无 `sharedDir`）：单文件 `local-sessions.json`，每个宿主实例一份；
 * - `sharedDir`：每会话一个 0600 文件，键为 `userId + system + account`，
 *   供多个 plugin-host 实例（dev / client-web）读写同一份会话，避免互相吊销。
 *
 * 设计前提：WitOps token 12h、无 refresh、单会话、logout 吊销全部。
 * 因此这里只存放 token、按账号隔离、并记录失效/退出来源；不存密码。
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

function normalizeSystem({ system, systemId, pluginId }) {
  return String(system ?? systemId ?? pluginId ?? '').trim()
}

function accountKeyOf(system, account) {
  return `${system}\u0000${String(account ?? '').trim().toLowerCase()}`
}

function userKeyOf(userId, system) {
  return `${userId}\u0000${system}`
}

function recordKeyOf(userId, system, account) {
  return `${userKeyOf(userId, system)}\u0000${String(account ?? '').trim().toLowerCase()}`
}

function sessionError(code, message, httpStatus, details) {
  const error = appError(code, message, details ? { details } : undefined)
  if (httpStatus) error.httpStatus = httpStatus
  return error
}

function isoOrNull(value) {
  return value ? new Date(value).toISOString() : null
}

function writeFilePrivate(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(temporary, text, { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(temporary, file)
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(file, 0o600)
    } catch {
      // 权限加固失败不影响会话可用性。
    }
  }
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/**
 * @param {object} options
 * @param {string|null} [options.sharedDir] 共享会话目录；设置后启用每会话一文件的跨实例模式
 * @param {string|null} [options.persistFile] 旧模式单文件路径
 */
export function createSessionStore({
  db = null,
  now = () => Date.now(),
  ttlMs = DEFAULT_SESSION_TTL_MS,
  maxEntries = DEFAULT_MAX_SESSIONS,
  sweepIntervalMs = SWEEP_INTERVAL_MS,
  persistFile = null,
  sharedDir = null,
  audit = () => {},
} = {}) {
  const shared = sharedDir ? path.resolve(sharedDir) : null
  /** handle -> entry */
  const byHandle = new Map()
  /** userKey -> entry */
  const byUser = new Map()
  /** accountKey -> { userId, handle } */
  const byAccount = new Map()
  /** recordKey -> entry（共享模式下的完整索引） */
  const byRecord = new Map()

  const fileOf = (entry) =>
    path.join(shared, `${crypto.createHash('sha256').update(recordKeyOf(entry.userId, entry.system, entry.account)).digest('hex')}.json`)

  function displayNameOf(userId) {
    const row = db?.prepare('SELECT display_name FROM user_account WHERE id = ?').get(String(userId))
    return row?.display_name ?? null
  }

  function index(entry) {
    byHandle.set(entry.handle, entry)
    byUser.set(userKeyOf(entry.userId, entry.system), entry)
    if (entry.account) {
      byAccount.set(accountKeyOf(entry.system, entry.account), {
        userId: entry.userId,
        handle: entry.handle,
      })
    }
    byRecord.set(recordKeyOf(entry.userId, entry.system, entry.account), entry)
  }

  function unindex(entry) {
    byHandle.delete(entry.handle)
    const userKey = userKeyOf(entry.userId, entry.system)
    if (byUser.get(userKey)?.handle === entry.handle) byUser.delete(userKey)
    const accountKey = accountKeyOf(entry.system, entry.account)
    if (byAccount.get(accountKey)?.handle === entry.handle) byAccount.delete(accountKey)
    byRecord.delete(recordKeyOf(entry.userId, entry.system, entry.account))
  }

  function normalizeEntry(raw) {
    if (!raw || typeof raw !== 'object') return null
    const userId = String(raw.userId ?? '')
    const system = String(raw.system ?? raw.pluginId ?? '')
    const handle = String(raw.handle ?? '')
    const expiresAt = Number(raw.expiresAt)
    if (!userId || !system || !handle || !Number.isFinite(expiresAt)) return null
    return {
      handle,
      userId,
      system,
      pluginId: String(raw.pluginId ?? system),
      account: String(raw.account ?? ''),
      token: String(raw.token ?? ''),
      witopsUserId: raw.witopsUserId ?? null,
      createdAt: Number(raw.createdAt) || now(),
      lastSeenAt: Number(raw.lastSeenAt) || now(),
      expiresAt,
      invalidAt: Number(raw.invalidAt) || null,
      invalidReason: raw.invalidReason ?? null,
      loggedOutAt: Number(raw.loggedOutAt) || null,
      renewAttemptAt: Number(raw.renewAttemptAt) || null,
    }
  }

  function persistEntry(entry) {
    if (shared) {
      writeFilePrivate(fileOf(entry), `${JSON.stringify({ version: 1, ...entry }, null, 2)}\n`)
      return
    }
    persistLegacy()
  }

  function persistLegacy() {
    if (shared || !persistFile) return
    const document = {
      version: 1,
      sessions: [...byHandle.values()].map((entry) => ({ ...entry })),
    }
    try {
      writeFilePrivate(persistFile, `${JSON.stringify(document, null, 2)}\n`)
    } catch {
      // 旧模式持久化失败不影响当前请求。
    }
  }

  function persist() {
    if (shared) return
    persistLegacy()
  }

  /**
   * 共享目录是跨进程真值，按目录重建索引。
   *
   * 不能用目录 mtime 判断是否需要重扫：写入走「临时文件 + rename」，同一 mtime tick 内
   * 完成的写入/重命名（Windows 与部分 tmpfs 的时间粒度足够粗）会让 mtime 原地不动，
   * 另一个实例就会一直读到自己索引里的旧记录（典型的：失效标记看不到，`online` 仍为 true）。
   * 而且 index() 只增不删，即便重扫也清不掉别的实例已经删掉的记录，所以这里整表重建。
   */
  function scanShared() {
    if (!shared) return
    let names = []
    try {
      names = fs.readdirSync(shared).filter((name) => name.endsWith('.json'))
    } catch {
      return
    }
    byHandle.clear()
    byUser.clear()
    byAccount.clear()
    byRecord.clear()
    for (const name of names) {
      const file = path.join(shared, name)
      const entry = normalizeEntry(readJsonFile(file))
      if (!entry) continue
      if (entry.expiresAt <= now()) {
        try {
          fs.unlinkSync(file)
        } catch {
          // 另一个进程可能已删。
        }
        continue
      }
      index(entry)
    }
  }

  function load() {
    if (shared) {
      scanShared()
      return
    }
    if (!persistFile || !fs.existsSync(persistFile)) return
    const document = readJsonFile(persistFile)
    const rows = Array.isArray(document?.sessions) ? document.sessions : []
    const stamp = now()
    for (const row of rows) {
      const entry = normalizeEntry(row)
      if (!entry || entry.expiresAt <= stamp) continue
      index(entry)
    }
  }

  function drop(entry, reason) {
    unindex(entry)
    if (shared) {
      try {
        fs.unlinkSync(fileOf(entry))
      } catch {
        // 已被删除。
      }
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
    for (const entry of ordered.slice(0, overflow)) drop(entry, 'evicted')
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

  function formatPublic(entry) {
    return {
      handle: entry.handle,
      userId: entry.userId,
      system: entry.system,
      pluginId: entry.pluginId,
      account: entry.account,
      createdAt: new Date(entry.createdAt).toISOString(),
      lastSeenAt: new Date(entry.lastSeenAt).toISOString(),
      expiresAt: new Date(entry.expiresAt).toISOString(),
      invalidAt: isoOrNull(entry.invalidAt),
      invalidReason: entry.invalidReason,
      loggedOutAt: isoOrNull(entry.loggedOutAt),
      online: !entry.loggedOutAt && !entry.invalidAt && Boolean(entry.token),
    }
  }

  /**
   * 建立会话。同一账号（system + account）被另一个用户占用时拒绝，不做抢占。
   */
  function create({ userId, system, systemId, pluginId, token, account, witopsUserId = null }) {
    const id = String(userId ?? '')
    const sys = normalizeSystem({ system, systemId, pluginId })
    const tokenText = String(token ?? '')
    if (!id || !sys) throw sessionError(ERROR_CODES.NOT_FOUND, '会话缺少用户或系统', 400)
    if (!tokenText) throw sessionError(ERROR_CODES.NOT_FOUND, '会话缺少访问令牌', 400)

    if (shared) scanShared()
    const accountKey = accountKeyOf(sys, account)
    const claim = byAccount.get(accountKey)
    if (claim && claim.userId !== id) {
      audit(sys, 'session.conflict', {
        userId: id,
        account: maskAccount(account),
        occupiedBy: claim.userId,
      })
      throw sessionError(ERROR_CODES.PERMISSION_DENIED, '该账号已被其他用户使用', 409, {
        displayName: displayNameOf(claim.userId),
      })
    }

    const previous = byUser.get(userKeyOf(id, sys))
    if (previous) drop(previous, 'replaced')

    evictIfNeeded()
    const stamp = now()
    const entry = {
      handle: crypto.randomUUID(),
      userId: id,
      system: sys,
      pluginId: String(pluginId ?? sys),
      token: tokenText,
      account: String(account ?? ''),
      witopsUserId,
      createdAt: stamp,
      lastSeenAt: stamp,
      expiresAt: stamp + ttlMs,
      invalidAt: null,
      invalidReason: null,
      loggedOutAt: null,
      renewAttemptAt: null,
    }
    index(entry)
    persistedAudit(entry, 'session.open')
    persistEntry(entry)
    return formatPublic(entry)
  }

  function persistedAudit(entry, kind) {
    audit(entry.pluginId, kind, {
      userId: entry.userId,
      account: maskAccount(entry.account),
      expiresAt: new Date(entry.expiresAt).toISOString(),
    })
  }

  /** 按用户+系统取记录（共享模式下命中索引；未命中时重扫目录）。 */
  function record({ userId, system, systemId, pluginId }) {
    const id = String(userId ?? '')
    const sys = normalizeSystem({ system, systemId, pluginId })
    if (!id || !sys) return null
    if (shared) scanShared()
    const entry = byUser.get(userKeyOf(id, sys))
    if (!entry) return null
    if (entry.expiresAt <= now()) {
      drop(entry, 'expired')
      return null
    }
    return entry
  }

  /** 宿主内部使用：取原始记录（含 token），用于转发请求时注入凭据。 */
  function entryOf(userId, systemOrPlugin) {
    const entry = record({ userId, system: systemOrPlugin })
    if (!entry) return null
    entry.lastSeenAt = now()
    if (!entry.invalidAt && !entry.loggedOutAt) persistEntry(entry)
    return { ...entry }
  }

  function statusOf(userId, systemOrPlugin) {
    const entry = record({ userId, system: systemOrPlugin })
    return entry ? formatPublic(entry) : null
  }

  /**
   * 校验 handle 属于该用户与该系统。不匹配一律返回 null（不泄露别人是否在线）。
   */
  function resolve({ handle, userId, system, systemId, pluginId }) {
    const entry = byHandle.get(String(handle ?? ''))
    if (!entry) return null
    const sys = normalizeSystem({ system, systemId, pluginId })
    if (entry.userId !== String(userId) || entry.system !== sys) return null
    if (entry.expiresAt <= now()) {
      drop(entry, 'expired')
      return null
    }
    if (entry.loggedOutAt || entry.invalidAt) return null
    entry.lastSeenAt = now()
    return { ...entry }
  }

  /** 局部更新记录字段（失效标记、退出来源、续期时间等）。 */
  function patch(userId, systemOrPlugin, fields) {
    const entry = record({ userId, system: systemOrPlugin })
    if (!entry) return null
    for (const [key, value] of Object.entries(fields ?? {})) {
      if (key === 'handle' || key === 'userId' || key === 'system') continue
      entry[key] = value
    }
    persistEntry(entry)
    return formatPublic(entry)
  }

  function invalidate(userId, systemOrPlugin, reason = 'connection-lost') {
    // 保留 token：插件仍用它请求平台，从而继续得到 `connection-lost`，
    // 面板才能区分「会话被吊销」和「未配置凭据」。
    return patch(userId, systemOrPlugin, {
      invalidAt: now(),
      invalidReason: String(reason || 'connection-lost'),
    })
  }

  function revoke({ handle, reason = 'logout' }) {
    const entry = byHandle.get(String(handle ?? ''))
    if (!entry) return false
    drop(entry, reason)
    return true
  }

  function revokeUser(userId, systemOrPlugin, { reason = 'admin' } = {}) {
    const entry = record({ userId, system: systemOrPlugin })
    if (!entry) return false
    drop(entry, reason)
    return true
  }

  function listOnline({ system = null } = {}) {
    if (shared) scanShared()
    const stamp = now()
    return [...byHandle.values()]
      .filter((entry) => entry.expiresAt > stamp)
      .filter((entry) => (system ? entry.system === String(system) : true))
      .map((entry) => ({
        userId: entry.userId,
        system: entry.system,
        pluginId: entry.pluginId,
        account: maskAccount(entry.account),
        createdAt: new Date(entry.createdAt).toISOString(),
        lastSeenAt: new Date(entry.lastSeenAt).toISOString(),
        expiresAt: new Date(entry.expiresAt).toISOString(),
        online: !entry.loggedOutAt && !entry.invalidAt && Boolean(entry.token),
      }))
  }

  /**
   * 旧 `local-sessions.json` → 共享目录的一次性迁移。
   * 返回导入条数；旧文件保持只读，不删除。
   */
  function importLegacy(legacyFile, { systemOf = (pluginId) => pluginId } = {}) {
    if (!shared || !legacyFile || !fs.existsSync(legacyFile)) return 0
    scanShared()
    const document = readJsonFile(legacyFile)
    const rows = Array.isArray(document?.sessions) ? document.sessions : []
    let imported = 0
    for (const row of rows) {
      const userId = String(row?.userId ?? '')
      const pluginId = String(row?.pluginId ?? '')
      const token = String(row?.token ?? '')
      const expiresAt = Number(row?.expiresAt)
      if (!userId || !pluginId || !token || !Number.isFinite(expiresAt) || expiresAt <= now()) continue
      const system = String(systemOf(pluginId) ?? pluginId)
      if (byUser.has(userKeyOf(userId, system))) continue
      const entry = {
        handle: String(row.handle ?? crypto.randomUUID()),
        userId,
        system,
        pluginId,
        token,
        account: String(row.account ?? ''),
        witopsUserId: row.witopsUserId ?? null,
        createdAt: Number(row.createdAt) || now(),
        lastSeenAt: Number(row.lastSeenAt) || now(),
        expiresAt,
        invalidAt: null,
        invalidReason: null,
        loggedOutAt: null,
        renewAttemptAt: null,
      }
      index(entry)
      persistEntry(entry)
      imported += 1
    }
    if (imported) audit('host', 'session.import', { imported, from: legacyFile })
    return imported
  }

  function size() {
    if (shared) scanShared()
    return byHandle.size
  }

  function stop() {
    clearInterval(timer)
    byHandle.clear()
    byUser.clear()
    byAccount.clear()
    byRecord.clear()
  }

  load()

  return {
    create,
    entryOf,
    record,
    resolve,
    patch,
    invalidate,
    revoke,
    revokeUser,
    statusOf,
    listOnline,
    importLegacy,
    sweep,
    size,
    stop,
    mode: shared ? 'shared' : 'local',
    sharedDir: shared,
  }
}
