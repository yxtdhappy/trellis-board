import {
  ACCOUNT_ID_PATTERN,
  ACCOUNTS_KEY,
  PLUGIN_ID,
  PLUGIN_VERSION,
  SYSTEM_ID_PATTERN,
  SYSTEMS_KEY,
  normalizeAccountList,
  normalizePresets,
  normalizeSystemList,
  text,
} from '../config.js'
import { HttpError } from '../http.js'

function passwordKey(accountId) {
  return `${PLUGIN_ID}/account-${accountId}`
}

export async function createAccountsService({ ctx, config }) {
  let accounts = normalizeAccountList(await ctx.store.get(ACCOUNTS_KEY))
  let systems = normalizeSystemList(await ctx.store.get(SYSTEMS_KEY))
  // 预设只是面板输入提示，不影响解析；消费方插件的 accountSystemId 仍以 id 为准。
  const presets = normalizePresets(config?.systemPresets)

  function persistAccounts() {
    return ctx.store.set(ACCOUNTS_KEY, accounts)
  }

  function persistSystems() {
    return ctx.store.set(SYSTEMS_KEY, systems)
  }

  // 其他插件订阅 `accounts-core/changed` 后重新解析凭据，无需重启。
  function notifyChanged(kind, id) {
    ctx.events
      .publish('accounts-core/changed', { kind, id: text(id), at: Date.now() })
      .catch((error) => ctx.log.warn('变更事件发布失败', { kind, message: error.message }))
  }

  async function readPasswords() {
    const entries = await Promise.all(
      accounts.map(async (account) => {
        try {
          return [account.id, text(await ctx.secrets.get(passwordKey(account.id)))]
        } catch {
          throw ctx.error(1001, '账号密码读取失败，请检查凭据存储')
        }
      }),
    )
    return new Map(entries)
  }

  async function accountViews() {
    const passwords = await readPasswords()
    return accounts.map((account) => ({
      ...account,
      hasPassword: Boolean(passwords.get(account.id)),
    }))
  }

  async function systemViews() {
    const passwords = await readPasswords()
    return systems.map((system) => {
      const account = accountById(system.accountId)
      return {
        ...system,
        hasAccount: Boolean(account),
        username: account?.username ?? '',
        hasPassword: Boolean(account && passwords.get(account.id)),
      }
    })
  }

  function accountById(id) {
    return accounts.find((account) => account.id === id) ?? null
  }

  function systemsOfAccount(id) {
    return systems.filter((system) => system.accountId === id).map((system) => system.id)
  }

  function nextAccountId() {
    let max = 0
    for (const account of accounts) {
      const match = /^acc-(\d+)$/.exec(account.id)
      if (match) max = Math.max(max, Number(match[1]))
    }
    return `acc-${max + 1}`
  }

  function requireAccount(id) {
    const account = accountById(text(id))
    if (!account) throw ctx.error(1004, `账号不存在: ${text(id)}`)
    return account
  }

  function requireSystem(id) {
    const systemId = text(id)
    const system = systems.find((item) => item.id === systemId)
    if (!system) throw ctx.error(1004, `系统不存在: ${systemId}`)
    return system
  }

  function presetViews() {
    const known = new Set(systems.map((system) => system.id))
    return presets.map((preset) => ({ ...preset, bound: known.has(preset.id) }))
  }

  async function status() {
    const views = await accountViews()
    return {
      plugin: PLUGIN_ID,
      version: PLUGIN_VERSION,
      accounts: views.length,
      systems: systems.length,
      missingPasswords: views.filter((account) => !account.hasPassword).map((a) => a.id),
    }
  }

  async function saveAccount(body = {}) {
    const username = text(body.username)
    if (!username) throw new HttpError(400, 'username 不能为空')
    const id = text(body.id)
    if (id && !ACCOUNT_ID_PATTERN.test(id)) {
      throw new HttpError(400, `账号 id 不合法: ${id}`)
    }
    const now = Date.now()
    const existing = id ? accountById(id) : null
    if (existing) {
      existing.username = username
      if (body.note !== undefined) existing.note = text(body.note)
      existing.updatedAt = now
    } else {
      accounts = [
        ...accounts,
        { id: id || nextAccountId(), username, note: text(body.note), updatedAt: now },
      ]
    }
    await persistAccounts()
    const created = id ? accountById(id) : accounts[accounts.length - 1]
    ctx.log.info('账号已保存', { id: created.id })
    notifyChanged('account', created.id)
    const view = (await accountViews()).find((account) => account.id === created.id)
    return { account: view, created: !existing }
  }

  async function deleteAccount(body = {}) {
    const account = requireAccount(body.id)
    const usedBy = systemsOfAccount(account.id)
    if (usedBy.length > 0) {
      throw new HttpError(409, `账号仍被系统引用：${usedBy.join(', ')}`, { systems: usedBy })
    }
    accounts = accounts.filter((item) => item.id !== account.id)
    await persistAccounts()
    try {
      await ctx.secrets.delete(passwordKey(account.id))
    } catch {
      /* 密码本就不存在时忽略 */
    }
    ctx.log.info('账号已删除', { id: account.id })
    notifyChanged('account', account.id)
    return { ok: true }
  }

  async function savePassword(body = {}) {
    const account = requireAccount(body.id)
    const password = text(body.password)
    if (!password) throw new HttpError(400, 'password 不能为空')
    await ctx.secrets.set(passwordKey(account.id), password)
    ctx.log.info('账号密码已更新', { id: account.id })
    notifyChanged('account', account.id)
    return { ok: true }
  }

  async function clearPassword(body = {}) {
    const account = requireAccount(body.id)
    await ctx.secrets.delete(passwordKey(account.id))
    ctx.log.info('账号密码已清除', { id: account.id })
    notifyChanged('account', account.id)
    return { ok: true }
  }

  async function saveSystem(body = {}) {
    const id = text(body.id)
    if (!id) throw new HttpError(400, 'id 不能为空')
    if (!SYSTEM_ID_PATTERN.test(id)) {
      throw new HttpError(400, 'id 需为 kebab-case（a-z、0-9、-）')
    }
    const accountId = text(body.accountId)
    if (accountId && !accountById(accountId)) {
      throw new HttpError(400, `账号不存在: ${accountId}`)
    }
    const baseUrl = text(body.baseUrl)
    if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
      throw new HttpError(400, 'baseUrl 必须以 http:// 或 https:// 开头')
    }
    const next = {
      id,
      name: text(body.name) || id,
      baseUrl,
      accountId,
      note: text(body.note),
      enabled: body.enabled !== false,
    }
    const index = systems.findIndex((item) => item.id === id)
    if (index >= 0) systems = systems.map((item, i) => (i === index ? next : item))
    else systems = [...systems, next]
    await persistSystems()
    ctx.log.info('系统绑定已保存', { id, accountId })
    notifyChanged('system', id)
    const view = (await systemViews()).find((system) => system.id === id)
    return { system: view }
  }

  async function deleteSystem(body = {}) {
    const system = requireSystem(body.id)
    systems = systems.filter((item) => item.id !== system.id)
    await persistSystems()
    ctx.log.info('系统绑定已删除', { id: system.id })
    notifyChanged('system', system.id)
    return { ok: true }
  }

  async function listSystems(params = {}) {
    return (await systemViews())
      .filter((item) => (params?.enabledOnly ? item.enabled : true))
      .map(({ id, name, baseUrl, accountId, enabled, username, hasAccount, hasPassword }) => ({
        id,
        name,
        baseUrl,
        accountId,
        enabled,
        username,
        hasAccount,
        hasPassword,
      }))
  }

  async function resolveCredential(params) {
    const systemId = text(params?.system)
    const system = systems.find((item) => item.id === systemId)
    if (!system) throw ctx.error(1004, `系统不存在: ${systemId}`)
    if (!system.enabled) throw ctx.error(1004, `系统已禁用: ${systemId}`)
    const account = accountById(system.accountId)
    if (!account) throw ctx.error(1004, `系统未绑定账号: ${systemId}`)
    let password = ''
    try {
      password = text(await ctx.secrets.get(passwordKey(account.id)))
    } catch {
      throw ctx.error(1001, '账号密码读取失败，请检查凭据存储')
    }
    if (!password) throw ctx.error(1004, `账号未设置密码: ${account.username}`)
    ctx.log.info('凭据已解析', { system: systemId, account: account.id })
    return {
      systemId,
      accountId: account.id,
      username: account.username,
      password,
      baseUrl: system.baseUrl || null,
    }
  }

  return {
    accountViews,
    systemViews,
    presetViews,
    counts: () => ({ accounts: accounts.length, systems: systems.length }),
    status,
    saveAccount,
    deleteAccount,
    savePassword,
    clearPassword,
    saveSystem,
    deleteSystem,
    listSystems,
    resolveCredential,
  }
}
