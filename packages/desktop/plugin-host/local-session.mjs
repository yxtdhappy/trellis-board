import { maskAccount } from '@trellis-board/server/plugins/session-store.js'

const REMEMBER_KEY = 'host/witops-core-session'
export const DEFAULT_RENEW_COOLDOWN_MS = 5 * 60 * 1000

function parseBody(result) {
  const body = result?.body ?? null
  if (body && typeof body === 'object') return body
  if (typeof body !== 'string' || !body.trim()) return null
  try {
    return JSON.parse(body)
  } catch {
    return null
  }
}

function reasonOf(data) {
  return data?.detail?.reason || data?.reason || data?.code || null
}

/**
 * 本机面板会话：token 存在会话存储（默认 `local-sessions.json`，配置共享目录后跨实例共享）。
 * 插件 `/session/open` 与 `/session/auto` 负责换 token；这里负责保存、恢复、失效标记与重连冷却。
 */
export function createLocalSessionHandler({
  sessions,
  actors,
  actor,
  userId,
  secretsStore,
  forwardPanel,
  systemIdOf = (pluginId) => pluginId,
  now = () => Date.now(),
  renewCooldownMs = DEFAULT_RENEW_COOLDOWN_MS,
}) {
  const rememberSupported = Boolean(secretsStore)
  // 用户显式退出后，本次宿主进程不再自动登录；重启后重新允许（保留兼容旧行为）。
  const autoDisabled = new Set()
  const systemOf = (pluginId) => String(systemIdOf(pluginId) ?? pluginId)

  async function readRemembered() {
    if (!secretsStore) return null
    try {
      const refs = await secretsStore.snapshot()
      const raw = refs.get(REMEMBER_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return null
      const account = String(parsed.account ?? '').trim()
      const password = String(parsed.password ?? '')
      return account && password ? { account, password } : null
    } catch {
      return null
    }
  }

  async function saveRemembered({ account, password }) {
    if (!secretsStore) return
    await secretsStore.set(REMEMBER_KEY, JSON.stringify({ account, password }))
  }

  async function clearRemembered() {
    if (!secretsStore) return
    await secretsStore.delete(REMEMBER_KEY)
  }

  async function open(pluginId, base, account, password) {
    const actorRef = actors.issue({ actor, pluginId }).ref
    const result = await forwardPanel(
      pluginId,
      'session/open',
      '',
      base,
      'POST',
      JSON.stringify({ account, password }),
      { 'content-type': 'application/json' },
      actorRef,
    )
    const data = parseBody(result)
    const status = Number.isInteger(result?.status) ? result.status : 200
    if (status >= 400 || !data?.token) return { result, entry: null }
    const entry = sessions.create({
      userId,
      system: systemOf(pluginId),
      pluginId,
      account: data.account ?? account,
      token: data.token,
      witopsUserId: data.userId ?? null,
    })
    return { result, entry }
  }

  async function auto(pluginId, base) {
    const actorRef = actors.issue({ actor, pluginId }).ref
    const result = await forwardPanel(
      pluginId,
      'session/auto',
      '',
      base,
      'POST',
      '{}',
      { 'content-type': 'application/json' },
      actorRef,
    )
    const data = parseBody(result)
    const status = Number.isInteger(result?.status) ? result.status : 200
    if (status >= 400 || !data?.token) return { result, entry: null, reason: reasonOf(data) }
    const entry = sessions.create({
      userId,
      system: systemOf(pluginId),
      pluginId,
      account: data.account ?? '',
      token: data.token,
      witopsUserId: data.userId ?? null,
    })
    return { result, entry, reason: null }
  }

  async function restoreRemembered(pluginId, base) {
    const remembered = await readRemembered()
    if (!remembered) return null
    const { result, entry } = await open(pluginId, base, remembered.account, remembered.password)
    // 只有明确的认证失败才清掉记住的密码；插件暂时离线/5xx 保留，下次再试。
    if (!entry && [401, 403].includes(Number(result?.status))) await clearRemembered()
    return entry
  }

  function snapshot(pluginId) {
    const record = sessions.record({ userId, system: systemOf(pluginId) })
    if (!record) return { record: null, online: false, invalidReason: null, cooldownMs: 0 }
    const online = !record.loggedOutAt && !record.invalidAt && Boolean(record.token)
    const remaining = record.renewAttemptAt
      ? Math.max(0, record.renewAttemptAt + renewCooldownMs - now())
      : 0
    return {
      record,
      online,
      invalidReason: record.invalidAt ? record.invalidReason || 'connection-lost' : record.loggedOutAt ? 'logged-out' : null,
      cooldownMs: remaining,
    }
  }

  function bodyOf(pluginId, { record, online, invalidReason, cooldownMs }) {
    const remembered =
      record && record.loggedOutAt === null && record.invalidAt !== null ? record.account : record?.account
    return {
      online,
      account: record ? maskAccount(record.account) : null,
      expiresAt: record ? new Date(record.expiresAt).toISOString() : null,
      source: record ? 'host' : null,
      remember: Boolean(remembered) ? rememberSupported && Boolean(remembered.account ?? remembered) : false,
      rememberSupported,
      invalidReason,
      renewCooldownMs: cooldownMs,
    }
  }

  /**
   * 用统一账号重连一次：先写 `renewAttemptAt`（无论成败都算一次尝试），成功则覆盖 token。
   */
  async function renew(pluginId, base) {
    const current = snapshot(pluginId)
    if (!current.record) return { status: 409, body: { error: '当前没有可续期的会话', reason: 'no-session' } }
    if (current.record.loggedOutAt) {
      return { status: 409, body: { error: '已退出登录，请手动输入账号密码', reason: 'logged-out' } }
    }
    if (current.cooldownMs > 0) {
      return {
        status: 429,
        body: {
          error: '刚刚尝试过重连，请稍后再试',
          reason: 'cooldown',
          retryAfterMs: current.cooldownMs,
        },
      }
    }
    const attemptAt = now()
    sessions.patch(userId, systemOf(pluginId), { renewAttemptAt: attemptAt })
    const result = await auto(pluginId, base)
    if (!result.entry) {
      const reason = result.reason || 'renew-failed'
      sessions.patch(userId, systemOf(pluginId), {
        invalidAt: now(),
        invalidReason: reason,
      })
      const status = Number.isInteger(result.result?.status) ? result.result.status : 502
      return {
        status,
        body: {
          error: parseBody(result.result)?.error || '用统一账号重连失败',
          reason,
          invalidReason: reason,
        },
      }
    }
    // create() 会写入全新记录；把本次尝试时间补回来，冷却才对后续点击生效。
    sessions.patch(userId, systemOf(pluginId), { renewAttemptAt: attemptAt })
    return {
      status: 200,
      body: {
        online: true,
        account: maskAccount(result.entry.account),
        expiresAt: result.entry.expiresAt,
        source: 'host',
        remember: Boolean(await readRemembered()),
        rememberSupported,
        invalidReason: null,
        renewCooldownMs: renewCooldownMs,
      },
    }
  }

  /** 宿主转发层检测到插件报告会话失效时调用。 */
  function invalidate({ pluginId, reason = 'connection-lost' }) {
    const record = sessions.record({ userId, system: systemOf(pluginId) })
    if (!record || record.loggedOutAt) return null
    if (record.invalidAt && record.invalidReason === reason) return record
    return sessions.invalidate(userId, systemOf(pluginId), reason)
  }

  async function handle({ pluginId, method, body, base }) {
    if (method === 'GET') {
      const current = snapshot(pluginId)
      if (current.record) return { status: 200, body: bodyOf(pluginId, current) }
      let entry = await restoreRemembered(pluginId, base)
      if (!entry && !autoDisabled.has(systemOf(pluginId))) {
        try {
          entry = (await auto(pluginId, base)).entry
        } catch {
          entry = null
        }
      }
      const next = snapshot(pluginId)
      if (entry && next.record) return { status: 200, body: bodyOf(pluginId, next) }
      return {
        status: 200,
        body: {
          online: false,
          account: null,
          expiresAt: null,
          source: null,
          remember: Boolean(await readRemembered()),
          rememberSupported,
          invalidReason: null,
          renewCooldownMs: 0,
        },
      }
    }

    if (method === 'DELETE') {
      // 保留一条 logged-out 记录：面板据此要求手输密码，而不是继续自动登录。
      sessions.patch(userId, systemOf(pluginId), {
        token: '',
        invalidAt: null,
        invalidReason: null,
        loggedOutAt: now(),
      })
      await clearRemembered()
      autoDisabled.add(systemOf(pluginId))
      return { status: 200, body: { online: false } }
    }

    if (method !== 'POST') {
      return { status: 405, body: { error: 'method not allowed' } }
    }

    let payload = null
    try {
      payload = typeof body === 'string' ? JSON.parse(body || '{}') : body
    } catch {
      payload = null
    }
    if (payload?.auto === true) return renew(pluginId, base)

    const account = String(payload?.account ?? '').trim()
    const password = String(payload?.password ?? '')
    const remember = payload?.remember === true
    if (!account || !password) {
      return { status: 400, body: { error: '请填写 WitOps 账号和密码' } }
    }

    const { result, entry } = await open(pluginId, base, account, password)
    if (!entry) return result
    autoDisabled.delete(systemOf(pluginId))
    if (remember && rememberSupported) await saveRemembered({ account, password })
    else await clearRemembered()
    sessions.patch(userId, systemOf(pluginId), { loggedOutAt: null, invalidAt: null, invalidReason: null })
    return {
      status: 200,
      body: {
        online: true,
        account: maskAccount(entry.account),
        expiresAt: entry.expiresAt,
        source: 'host',
        remember: remember && rememberSupported,
        rememberSupported,
        invalidReason: null,
        renewCooldownMs: 0,
      },
    }
  }

  return { handle, renew, invalidate, snapshot, rememberSupported }
}
