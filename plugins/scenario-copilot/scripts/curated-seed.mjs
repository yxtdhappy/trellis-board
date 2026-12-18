#!/usr/bin/env node
/**
 * curated 回归幂等初始化示例脚本（由场景插件在 Playwright 之前执行）。
 *
 * 只演示插件机制，不含任何真实业务的路径、实体 id 或文案：
 * 从 MOM_TARGET_URL / MOM_USERNAME / MOM_PASSWORD / MOM_ORG_ID / MOM_ORG_NAME
 * 读取认证信息，登录并切换组织，然后调用一个通用的幂等 seed 接口。
 * seed 接口默认 `/appgw/sample-service/api/seed`，可用 MOM_SEED_API 覆盖；
 * 记录 id / 标记默认 `demo-item-1` / `curated-seed sample`，可用 MOM_SEED_ID / MOM_SEED_MARKER 覆盖。
 * 已达标时不发写请求。
 */
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 平台网关默认前缀与共享系统服务路径（平台机制，不是应用专属内容）。
const LOGIN_PATH = '/appgw/common-system-service/api/auth/login'
const FIND_ORG_PATH = '/appgw/common-system-service/api/auth/findOrgList'
const SWITCH_ORG_PATH = '/appgw/common-system-service/api/auth/switchOrg'
// 示例 seed 接口前缀：实际项目可用 MOM_SEED_API 覆盖为自己的后端。
const DEFAULT_SEED_API = '/appgw/sample-service/api/seed'

const DEFAULTS = {
  seedId: 'demo-item-1',
  seedMarker: 'curated-seed sample',
}

const SUCCESS_CODE = 20000

function text(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim()
}

function b64(value) {
  return Buffer.from(String(value), 'utf8').toString('base64')
}

async function postJson(fetchImpl, url, body, { token = '', timeoutMs = 15_000 } = {}) {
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
    throw new Error(`请求失败 ${url}: ${cause?.message || cause}`)
  }
  let payload
  try {
    payload = await response.json()
  } catch {
    throw new Error(`返回非 JSON ${url}（HTTP ${response.status}）`)
  }
  return { status: response.status, payload }
}

async function callApi(fetchImpl, url, body, options, label) {
  const { status, payload } = await postJson(fetchImpl, url, body, options)
  if (payload?.code !== SUCCESS_CODE) {
    throw new Error(
      `${label}失败: HTTP ${status} code=${payload?.code ?? 'unknown'} ${text(payload?.msg) || text(payload?.message)}`,
    )
  }
  return payload.data
}

function originOf(targetUrl) {
  const raw = text(targetUrl)
  if (!raw) throw new Error('缺少 MOM_TARGET_URL（目标页面地址）')
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`MOM_TARGET_URL 不是合法地址: ${raw}`)
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error(`MOM_TARGET_URL 只支持 http/https: ${raw}`)
  return url.origin
}

function pickOrg(orgs, { orgId, orgName }) {
  const list = Array.isArray(orgs) ? orgs.filter((org) => org && text(org.id)) : []
  if (list.length === 0) throw new Error('fixture 账号没有可用组织，无法建立组织上下文')
  if (orgId) {
    const found = list.find((org) => text(org.id) === text(orgId))
    if (!found) {
      throw new Error(
        `未找到 MOM_ORG_ID=${orgId} 对应的组织；可用: ${list.map((org) => `${org.id}:${text(org.name)}`).join(', ')}`,
      )
    }
    return found
  }
  if (orgName) {
    const wanted = text(orgName)
    const exact = list.find((org) => text(org.name) === wanted)
    const partial = exact || list.find((org) => text(org.name).includes(wanted))
    if (!partial) {
      throw new Error(
        `未找到 MOM_ORG_NAME=${wanted} 对应的组织；可用: ${list.map((org) => text(org.name)).join(', ')}`,
      )
    }
    return partial
  }
  if (list.length === 1) return list[0]
  throw new Error(
    `账号属于多个组织，请配置 MOM_ORG_NAME 或 MOM_ORG_ID；可用: ${list.map((org) => text(org.name)).join(', ')}`,
  )
}

/** 登录并切换组织：组织级接口要求 token 带组织上下文。 */
export async function authenticate({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const origin = originOf(env.MOM_TARGET_URL)
  const username = text(env.MOM_USERNAME)
  const password = text(env.MOM_PASSWORD)
  if (!username || !password) {
    throw new Error('缺少 MOM_USERNAME / MOM_PASSWORD，无法认证 seed 初始化')
  }
  const login = await postJson(fetchImpl, `${origin}${LOGIN_PATH}`, {
    p1: b64(username),
    p2: b64(password),
  })
  if (login.payload?.code !== SUCCESS_CODE) {
    throw new Error(
      `登录失败: HTTP ${login.status} code=${login.payload?.code ?? 'unknown'} ${
        text(login.payload?.msg) || text(login.payload?.message)
      }`,
    )
  }
  const token = text(login.payload?.data)
  if (!token) throw new Error('登录成功但未返回 token')

  const orgs = await callApi(fetchImpl, `${origin}${FIND_ORG_PATH}`, {}, { token }, '查询组织列表')
  const org = pickOrg(orgs, { orgId: env.MOM_ORG_ID, orgName: env.MOM_ORG_NAME })
  await callApi(
    fetchImpl,
    `${origin}${SWITCH_ORG_PATH}`,
    { orgId: text(org.id) },
    { token },
    `切换组织 ${text(org.name) || text(org.id)}`,
  )
  return { origin, token, orgId: text(org.id), orgName: text(org.name) }
}

function seedIds(env) {
  return {
    seedId: text(env.MOM_SEED_ID) || DEFAULTS.seedId,
    seedMarker: text(env.MOM_SEED_MARKER) || DEFAULTS.seedMarker,
  }
}

function seedApiOf(env) {
  const configured = text(env.MOM_SEED_API)
  if (!configured) return DEFAULT_SEED_API
  return `/${configured.replace(/^\/+/, '').replace(/\/+$/, '')}`
}

/** 幂等确保 seed 记录的标记字段等于 MOM_SEED_MARKER：不一致时合并原字段保存并复查。 */
async function ensureSeedMarker({ origin, token, fetchImpl, seedApi, ids, log }) {
  const detailUrl = `${origin}${seedApi}/detail`
  const saveUrl = `${origin}${seedApi}/save`
  const detail = await callApi(
    fetchImpl,
    detailUrl,
    { id: ids.seedId },
    { token },
    '读取 seed 详情',
  )
  if (!detail || typeof detail !== 'object') throw new Error('seed 详情响应为空')
  if (text(detail.marker) === ids.seedMarker) {
    log(`[curated-seed] seed=${ids.seedId} marker 已达标，跳过保存`)
    return { changed: false, marker: ids.seedMarker }
  }
  const payload = {
    ...detail,
    id: detail.id ?? ids.seedId,
    marker: ids.seedMarker,
  }
  await callApi(fetchImpl, saveUrl, payload, { token }, '恢复 seed 标记')
  const check = await callApi(fetchImpl, detailUrl, { id: ids.seedId }, { token }, '复查 seed 详情')
  if (text(check?.marker) !== ids.seedMarker) {
    throw new Error(
      `seed 标记恢复后复查未通过: 期望 "${ids.seedMarker}"，实际 "${text(check?.marker)}"`,
    )
  }
  log(`[curated-seed] seed=${ids.seedId} marker 已恢复并复查通过`)
  return { changed: true, marker: ids.seedMarker }
}

export async function runCuratedSeed({
  env = process.env,
  fetchImpl = globalThis.fetch,
  log = (line) => console.log(line),
} = {}) {
  const ids = seedIds(env)
  const seedApi = seedApiOf(env)
  const auth = await authenticate({ env, fetchImpl })
  log(`[curated-seed] auth org=${auth.orgName || auth.orgId}`)
  const seed = await ensureSeedMarker({
    origin: auth.origin,
    token: auth.token,
    fetchImpl,
    seedApi,
    ids,
    log,
  })
  return { orgId: auth.orgId, seed }
}

const isMain = (() => {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return (
      pathToFileURL(path.resolve(entry)).href === pathToFileURL(fileURLToPath(import.meta.url)).href
    )
  } catch {
    return false
  }
})()

if (isMain) {
  runCuratedSeed().catch((error) => {
    console.error(`[curated-seed] 初始化失败: ${error?.message || error}`)
    process.exitCode = 1
  })
}
