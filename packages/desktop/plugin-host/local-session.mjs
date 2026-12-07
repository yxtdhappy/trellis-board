import { maskAccount } from '@trellis-board/server/plugins/session-store.js'

const REMEMBER_KEY = 'host/witops-core-session'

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

/**
 * 本机面板会话：token 存 `local-sessions.json`，可选密码存宿主 secrets。
 * 插件 `/session/open` 与 `/session/auto` 负责换 token；这里只做宿主侧的保存/恢复。
 */
export function createLocalSessionHandler({
  sessions,
  actors,
  actor,
  userId,
  secretsStore,
  forwardPanel,
}) {
  const rememberSupported = Boolean(secretsStore)
  // 用户显式退出后，本次宿主进程不再自动登录；重启后重新允许。
  const autoDisabled = new Set()
  const sessionKey = (pluginId) => `${userId}\u0000${pluginId}`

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
    if (status >= 400 || !data?.token) return null
    return sessions.create({
      userId,
      pluginId,
      account: data.account ?? '',
      token: data.token,
      witopsUserId: data.userId ?? null,
    })
  }

  async function restoreRemembered(pluginId, base) {
    const remembered = await readRemembered()
    if (!remembered) return null
    const { result, entry } = await open(pluginId, base, remembered.account, remembered.password)
    // 只有明确的认证失败才清掉记住的密码；插件暂时离线/5xx 保留，下次再试。
    if (!entry && [401, 403].includes(Number(result?.status))) await clearRemembered()
    return entry
  }

  async function handle({ pluginId, method, body, base }) {
    if (method === 'GET') {
      let entry = sessions.statusOf(userId, pluginId)
      if (!entry) entry = await restoreRemembered(pluginId, base)
      if (!entry && !autoDisabled.has(sessionKey(pluginId))) {
        try {
          entry = await auto(pluginId, base)
        } catch {
          entry = null
        }
      }
      return {
        status: 200,
        body: {
          online: Boolean(entry),
          account: entry ? maskAccount(entry.account) : null,
          expiresAt: entry?.expiresAt ?? null,
          source: entry ? 'host' : null,
          remember: Boolean(await readRemembered()),
          rememberSupported,
        },
      }
    }

    if (method === 'DELETE') {
      sessions.revokeUser(userId, pluginId, { reason: 'logout' })
      await clearRemembered()
      autoDisabled.add(sessionKey(pluginId))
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
    const account = String(payload?.account ?? '').trim()
    const password = String(payload?.password ?? '')
    const remember = payload?.remember === true
    if (!account || !password) {
      return { status: 400, body: { error: '请填写 WitOps 账号和密码' } }
    }

    const { result, entry } = await open(pluginId, base, account, password)
    if (!entry) return result
    autoDisabled.delete(sessionKey(pluginId))
    if (remember && rememberSupported) await saveRemembered({ account, password })
    else await clearRemembered()
    return {
      status: 200,
      body: {
        online: true,
        account: maskAccount(entry.account),
        expiresAt: new Date(entry.expiresAt).toISOString(),
        source: 'host',
        remember: remember && rememberSupported,
        rememberSupported,
      },
    }
  }

  return { handle, rememberSupported }
}
