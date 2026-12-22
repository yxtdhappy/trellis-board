/**
 * fixture 专用账号鉴权。
 *
 * fixture 模板里的 HTTP 实体用 `{{env.MOM_TOKEN}}` 调用后端接口。以前这个 token 只能手工
 * 填进 `fixturesToken`，而且一旦用 UI 账号（demo-user）登录同一个账号体系，共享 token 会被踢掉。
 * 这里改用独立的 fixture 账号：按需登录换 token，UI 的登录态与它互不影响。
 */

const LOGIN_PATH = '/appgw/common-system-service/api/auth/login'
const SWITCH_ORG_PATH = '/appgw/common-system-service/api/auth/switchOrg'
const SUCCESS_CODE = 20000
const DEFAULT_TIMEOUT_MS = 10_000

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function b64(value) {
  return Buffer.from(String(value), 'utf8').toString('base64')
}

export function fixtureAuthError(code, message, status = 400, detail = null) {
  const error = new Error(message)
  error.code = code
  error.status = status
  error.detail = detail
  return error
}

/**
 * 登录网关与目标页面同源（面板里填的 `targetUrl`），登录/切组织都挂在同一个 `/appgw` 网关前缀下。
 * 解析不出来就让调用方显式报错，不做 127.0.0.1 之类的静默兜底。
 */
function authBaseUrlOf(config = {}) {
  const raw = text(config.targetUrl)
  if (!raw) return ''
  try {
    const url = new URL(raw)
    return /^https?:$/.test(url.protocol) ? `${url.protocol}//${url.host}` : ''
  } catch {
    return ''
  }
}

/** 是否配置了 fixture 鉴权来源：显式 token 或 fixture 账号密码。 */
export function hasFixtureAuth(config = {}, secretValues = {}) {
  return Boolean(
    text(secretValues.fixturesToken) ||
    text(config.fixturesToken) ||
    text(secretValues.fixturesPassword) ||
    text(config.fixturesPassword),
  )
}

async function postJson(fetchImpl, url, { token, body, timeoutMs }) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers['Weareint-Token'] = token
  const signal =
    typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined
  let response
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body ?? {}),
      signal,
    })
  } catch (cause) {
    throw fixtureAuthError('fixture-auth-unreachable', `fixture 鉴权请求失败: ${url}`, 502, {
      cause: String(cause?.message || cause),
    })
  }
  let payload
  try {
    payload = await response.json()
  } catch {
    throw fixtureAuthError('fixture-auth-bad-response', `fixture 鉴权返回非 JSON: ${url}`, 502, {
      status: response.status,
    })
  }
  return payload
}

async function login(fetchImpl, { baseUrl, username, password, timeoutMs }) {
  const payload = await postJson(fetchImpl, `${baseUrl}${LOGIN_PATH}`, {
    body: { p1: b64(username), p2: b64(password) },
    timeoutMs,
  })
  if (payload?.code !== SUCCESS_CODE) {
    throw fixtureAuthError(
      'fixture-login-failed',
      `fixture 账号登录失败（${username}）: ${text(payload?.msg) || text(payload?.message) || `code ${payload?.code}`}`,
      502,
      { code: payload?.code ?? null },
    )
  }
  const token = text(payload?.data)
  if (!token) {
    throw fixtureAuthError('fixture-login-failed', 'fixture 账号登录成功但未返回 token', 502, {
      code: payload?.code ?? null,
    })
  }
  return token
}

/** 切组织：组织级接口要求 token 上带组织上下文。 */
async function switchOrg(fetchImpl, { baseUrl, token, orgId, timeoutMs }) {
  const payload = await postJson(fetchImpl, `${baseUrl}${SWITCH_ORG_PATH}`, {
    token,
    body: { orgId },
    timeoutMs,
  })
  if (payload?.code !== SUCCESS_CODE) {
    throw fixtureAuthError(
      'fixture-switch-org-failed',
      `fixture 账号切换组织失败（orgId=${orgId}）: ${text(payload?.msg) || text(payload?.message) || `code ${payload?.code}`}`,
      502,
      { code: payload?.code ?? null, orgId },
    )
  }
  return token
}

/**
 * 解析 fixture 运行要注入 `env.MOM_TOKEN` 的 token。
 *
 * - `fixturesToken`（secret 或配置）显式存在时直接用它，不再登录；
 * - 否则用 `fixturesUsername` / `fixturesPassword` 登录换 token，配置了 `fixturesOrgId` 时再切组织；
 * - 两者都没有、或登录/切组织失败时抛错，错误信息里只带账号与网关 code，绝不回显 token。
 *
 * `options.fetchImpl` 用于测试注入，默认走全局 fetch。
 */
export async function resolveFixtureToken(config = {}, secretValues = {}, options = {}) {
  const explicit = text(secretValues.fixturesToken) || text(config.fixturesToken)
  if (explicit) return explicit

  const username = text(config.fixturesUsername)
  const password = text(secretValues.fixturesPassword) || text(config.fixturesPassword)
  if (!username || !password) {
    throw fixtureAuthError(
      'fixture-credentials-missing',
      'fixture 鉴权未配置：填写 fixturesUsername / fixturesPassword，或提供 fixturesToken',
      400,
      { username },
    )
  }
  const baseUrl = authBaseUrlOf(config)
  if (!baseUrl) {
    throw fixtureAuthError(
      'fixture-auth-base-missing',
      '无法解析 fixture 登录网关：请先配置 targetUrl（登录接口与目标页面同源）',
      400,
    )
  }
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const timeoutMs =
    Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
      ? Number(options.timeoutMs)
      : DEFAULT_TIMEOUT_MS
  const token = await login(fetchImpl, { baseUrl, username, password, timeoutMs })
  const orgId = text(config.fixturesOrgId)
  if (orgId) await switchOrg(fetchImpl, { baseUrl, token, orgId, timeoutMs })
  return token
}
