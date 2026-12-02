export const PLUGIN_ID = 'accounts-core'
export const PLUGIN_VERSION = '1.0.0'
export const ACCOUNTS_KEY = 'accounts'
export const SYSTEMS_KEY = 'systems'
export const SYSTEM_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
export const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

// 面板输入提词；插件配置里的 config.systemPresets 会整包覆盖它。
export const DEFAULT_PRESETS = [
  { id: 'witops', name: 'WitOps 平台' },
  { id: 'jenkins', name: 'Jenkins' },
  { id: 'scenario', name: 'Scenario Copilot' },
]

export function text(value) {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

export function normalizeAccountList(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      id: text(item.id),
      username: text(item.username),
      note: text(item.note),
      updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : null,
    }))
    .filter((item) => item.id && item.username)
}

export function normalizeSystemList(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      id: text(item.id),
      name: text(item.name) || text(item.id),
      baseUrl: text(item.baseUrl),
      accountId: text(item.accountId),
      note: text(item.note),
      enabled: item.enabled !== false,
    }))
    .filter((item) => item.id)
}

export function normalizePresets(value) {
  const source = Array.isArray(value) ? value : DEFAULT_PRESETS
  return source
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({ id: text(item.id), name: text(item.name) || text(item.id) }))
    .filter((item) => item.id && SYSTEM_ID_PATTERN.test(item.id))
}
