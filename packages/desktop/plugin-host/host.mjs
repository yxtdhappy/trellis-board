#!/usr/bin/env node
/**
 * 桌面 EXE 本机插件宿主。
 *
 * 由 Rust `plugin_host.rs` 按需拉起：只监听 127.0.0.1 的随机端口，内部接口要求
 * bearer token；面板静态资源走 `<secret>` 前缀，iframe 无需 Cookie/Token。
 *
 * 复用服务端的 `createPluginRuntime`（supervisor/store/task-service），不复制插件协议。
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createDesktopSecrets } from './secrets.js'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import {
  classifyAuditResult,
  createAgentAudit,
  extractAuditResponse,
  readAuditUploadConfig,
} from './agent-audit.js'
import { createLocalSessionHandler } from './local-session.mjs'

const HOST_DIR = path.dirname(fileURLToPath(import.meta.url))
const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
  ['.woff', 'font/woff'],
  ['.ttf', 'font/ttf'],
  ['.ico', 'image/x-icon'],
])
const BODY_LIMIT = 2 * 1024 * 1024
const EVENT_HEARTBEAT_MS = 15_000

function parseArgs(argv) {
  const options = {
    port: 0,
    host: '127.0.0.1',
    dataDir: '',
    appDir: HOST_DIR,
    runtimeDir: '',
    pluginsDir: '',
    userPluginsDir: '',
    stateFile: '',
    agentApiFile: '',
    auditConfigFile: '',
    userJson: '',
    hostVersion: '0.0.0',
    token: '',
    secret: '',
    panelPrefix: '',
    repositories: [],
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const value = argv[index + 1]
    switch (arg) {
      case '--port':
        options.port = Number(value)
        index += 1
        break
      case '--data-dir':
        options.dataDir = String(value || '')
        index += 1
        break
      case '--app-dir':
        options.appDir = String(value || HOST_DIR)
        index += 1
        break
      case '--runtime-dir':
        options.runtimeDir = String(value || '')
        index += 1
        break
      case '--plugins-dir':
        options.pluginsDir = String(value || '')
        index += 1
        break
      case '--user-plugins-dir':
        options.userPluginsDir = String(value || '')
        index += 1
        break
      case '--state-file':
        options.stateFile = String(value || '')
        index += 1
        break
      case '--agent-api-file':
        options.agentApiFile = String(value || '')
        index += 1
        break
      case '--audit-config-file':
        options.auditConfigFile = String(value || '')
        index += 1
        break
      case '--user-json':
        options.userJson = String(value || '')
        index += 1
        break
      case '--host-version':
        options.hostVersion = String(value || '0.0.0')
        index += 1
        break
      case '--token':
        options.token = String(value || '')
        index += 1
        break
      case '--secret':
        options.secret = String(value || '')
        index += 1
        break
      case '--panel-prefix':
        options.panelPrefix = String(value || '').replace(/\/$/, '')
        index += 1
        break
      case '--repository':
        if (value) options.repositories.push(String(value))
        index += 1
        break
      default:
        break
    }
  }
  return options
}

function fail(message) {
  process.stderr.write(`[desktop-plugin-host] ${message}\n`)
  process.exit(2)
}

function readTextBody(request, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk
      if (body.length > limit) {
        reject(new Error('请求体过大'))
        request.destroy()
      }
    })
    request.on('end', () => resolve(body))
    request.on('error', reject)
  })
}

function readJsonBody(request, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk
      if (body.length > limit) {
        reject(new Error('请求体过大'))
        request.destroy()
      }
    })
    request.on('end', () => {
      if (!body.trim()) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(body))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    request.on('error', reject)
  })
}

function sendJson(response, status, payload, extraHeaders = {}) {
  if (response.headersSent) {
    response.destroy()
    return
  }
  const source = JSON.stringify(payload ?? null)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(source),
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  response.end(source)
}

function contentTypeOf(file) {
  return MIME_TYPES.get(path.extname(file).toLowerCase()) || 'application/octet-stream'
}

function safeJoin(root, relative) {
  const target = path.resolve(root, `.${path.sep}${relative}`)
  const inside = path.relative(root, target)
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return null
  return target
}

function panelHtml(html, secret, prefix = '') {
  // 面板 HTML 里的 /api/plugins/<id>/... 由本机宿主提供；换成 secret 前缀后
  // iframe 子资源仍走同一个匿名通道，不会打到 Board 服务端。
  if (!html.includes('/api/plugins/')) return html
  return html.replaceAll('/api/plugins/', `${prefix}/s/${secret}/`)
}

const options = parseArgs(process.argv.slice(2))
if (!options.dataDir) fail('缺少 --data-dir')
if (!options.token) fail('缺少 --token')
if (!options.secret) fail('缺少 --secret')

const pluginsDir = options.pluginsDir
  ? path.resolve(options.pluginsDir)
  : path.join(path.resolve(options.dataDir), 'plugins')
const dataDir = path.resolve(options.dataDir)
const appDir = path.resolve(options.appDir)
const runtimeDir = options.runtimeDir ? path.resolve(options.runtimeDir) : appDir
const userPluginsDir = options.userPluginsDir ? path.resolve(options.userPluginsDir) : pluginsDir
const stateFile = options.stateFile
  ? path.resolve(options.stateFile)
  : path.join(dataDir, 'plugin-state.json')
const agentApiFile = options.agentApiFile
  ? path.resolve(options.agentApiFile)
  : path.join(dataDir, 'plugin-agent-api.json')
const agentToken = randomBytes(32).toString('hex')
const legacyPluginsFile = path.join(pluginsDir, 'plugins.json')
const migratedPluginsFile = path.join(pluginsDir, 'plugins.json.migrated')

let parsedUserInfo = null
if (options.userJson) {
  try {
    const raw = JSON.parse(options.userJson)
    if (raw && typeof raw === 'object') parsedUserInfo = raw
  } catch {
    parsedUserInfo = null
  }
}

// 与 packages/desktop/src-tauri/src/plugin_host.rs 的 BUILTIN_PLUGINS 保持同步。
const BUILTIN_PLUGINS = [
  ['acp-dispatch', 10],
  ['witops-core', 20],
  ['accounts-core', 30],
  ['scenario-copilot', 40],
  ['jenkins-ops', 50],
  ['a2a-intake', 60],
]

function writeStateFileAtomic(file, document) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(document, null, 2)}\n`)
  fs.renameSync(temp, file)
}

function readJsonOrNull(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/** 维护极简 plugin-state.json（不写 plugins/plugins.json），并一次性迁移旧 plugins.json。 */
function ensurePluginState() {
  const hasState = fs.existsSync(stateFile)
  const legacyExists = !hasState && fs.existsSync(legacyPluginsFile)
  const sourceDoc = hasState
    ? readJsonOrNull(stateFile)
    : legacyExists
      ? readJsonOrNull(legacyPluginsFile)
      : null
  const existing = Array.isArray(sourceDoc?.plugins) ? sourceDoc.plugins : []
  const byId = new Map(
    existing
      .filter((entry) => entry && typeof entry.id === 'string')
      .map((entry) => [entry.id, entry]),
  )

  const statePlugins = BUILTIN_PLUGINS.map(([id, defaultSort]) => {
    const prev = byId.get(id)
    return {
      id,
      enabled: typeof prev?.enabled === 'boolean' ? prev.enabled : false,
      sort: typeof prev?.sort === 'number' ? prev.sort : defaultSort,
    }
  })

  for (const entry of existing) {
    if (!entry || typeof entry.id !== 'string') continue
    if (BUILTIN_PLUGINS.some(([builtin]) => builtin === entry.id)) continue
    const minimal = {
      id: entry.id,
      enabled: typeof entry.enabled === 'boolean' ? entry.enabled : false,
    }
    if (typeof entry.sort === 'number') minimal.sort = entry.sort
    if (typeof entry.module === 'string' && entry.module.trim()) minimal.module = entry.module
    statePlugins.push(minimal)
  }

  const nextDoc = { version: 1, plugins: statePlugins }
  writeStateFileAtomic(stateFile, nextDoc)
  if (legacyExists) {
    try {
      fs.renameSync(legacyPluginsFile, migratedPluginsFile)
    } catch {
      /* 忽略重命名失败 */
    }
  }
  return nextDoc
}

function resolveBuiltinModule(id) {
  const overrideModule = path.join(userPluginsDir, id, 'index.js')
  const overrideManifest = path.join(userPluginsDir, id, 'plugin.json')
  if (fs.existsSync(overrideModule) && fs.existsSync(overrideManifest)) {
    return overrideModule
  }
  return path.join(runtimeDir, 'plugins', id, 'index.js')
}

function buildRuntimeEntries() {
  const doc = ensurePluginState()
  return doc.plugins.map((entry) => ({
    id: entry.id,
    module: entry.module || resolveBuiltinModule(entry.id),
    enabled: entry.enabled === true,
    sort: typeof entry.sort === 'number' ? entry.sort : null,
    config: {},
  }))
}

function updateOrderInStateFile(ordered, sorts) {
  const doc = ensurePluginState()
  const byId = new Map(doc.plugins.map((entry) => [entry.id, entry]))
  const head = ordered.map((id) => byId.get(id)).filter(Boolean)
  const rest = doc.plugins.filter((entry) => !head.includes(entry))
  for (const entry of head) {
    entry.sort = sorts.get(entry.id)
  }
  writeStateFileAtomic(stateFile, { version: 1, plugins: [...head, ...rest] })
}

process.env.TRELLIS_BOARD_DATA_DIR = dataDir
process.env.TRELLIS_BOARD_PLUGINS_DIR = pluginsDir
const secretsFile = path.join(dataDir, 'secrets.json')
if (fs.existsSync(secretsFile)) process.env.TRELLIS_BOARD_SECRETS_FILE = secretsFile

fs.mkdirSync(pluginsDir, { recursive: true })
fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true })

const { getDefaultDatabase } = await import('@trellis-board/server/database.js')
const { createPluginStore } = await import('@trellis-board/server/plugins/store.js')
const { createPluginRuntime } = await import('@trellis-board/server/plugins/runtime.js')
const { createActorContext } = await import('@trellis-board/server/plugins/actor-context.js')
const { createSessionStore, maskAccount } =
  await import('@trellis-board/server/plugins/session-store.js')

const logger = {
  info: (...args) => process.stderr.write(`[info] ${args.map(formatLog).join(' ')}\n`),
  warn: (...args) => process.stderr.write(`[warn] ${args.map(formatLog).join(' ')}\n`),
  error: (...args) => process.stderr.write(`[error] ${args.map(formatLog).join(' ')}\n`),
  debug: (...args) => process.stderr.write(`[debug] ${args.map(formatLog).join(' ')}\n`),
}
const auditUploadConfig = readAuditUploadConfig(options.auditConfigFile)
const agentAudit = createAgentAudit({
  dataDir,
  uploadConfig: auditUploadConfig,
  logger,
})

function formatLog(value) {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

const repositories = options.repositories.map((repoPath) => ({
  id: path.basename(repoPath),
  name: path.basename(repoPath),
  path: repoPath,
}))
const db = getDefaultDatabase({ logger })
const pluginStore = createPluginStore({ db })

// 若迁移自旧 plugins.json，把遗留的 witops-core developerMap/assignee 一次性导入 store。
ensurePluginState()
if (
  fs.existsSync(migratedPluginsFile) &&
  pluginStore.getState('witops-core', 'legacyDeveloperConfig') == null
) {
  const legacyDoc = readJsonOrNull(migratedPluginsFile)
  const witopsEntry = Array.isArray(legacyDoc?.plugins)
    ? legacyDoc.plugins.find((item) => item?.id === 'witops-core')
    : null
  const cfg = witopsEntry?.config
  if (cfg && typeof cfg === 'object' && (cfg.developerMap || cfg.assignee)) {
    pluginStore.setState('witops-core', 'legacyDeveloperConfig', {
      developerMap:
        cfg.developerMap && typeof cfg.developerMap === 'object' ? cfg.developerMap : {},
      assignee: typeof cfg.assignee === 'string' ? cfg.assignee : '',
    })
  }
}

const secretsStore =
  process.env.TRELLIS_DESKTOP_SECRETS_PIPE === '1' ? createDesktopSecrets({ dataDir }) : null

// 本机宿主只有一个用户；actor 仍走同一套签名/解析，插件不需要知道宿主角色。
const localUserId = String(parsedUserInfo?.userId ?? parsedUserInfo?.id ?? 'local')
const localActor = {
  userId: localUserId,
  user: {
    id: localUserId,
    userId: localUserId,
    username: parsedUserInfo?.username ?? null,
    displayName: parsedUserInfo?.displayName ?? parsedUserInfo?.username ?? '本机用户',
    serverUrl: parsedUserInfo?.serverUrl ?? null,
  },
  systemAdmin: true,
  teams: [],
  projects: [],
  activeTeamId: null,
}
const actors = createActorContext({ db: null })

/**
 * 跨实例共享会话目录：默认 `~/.config/trellis-board/plugin-sessions/`，
 * `TRELLIS_SHARED_SESSIONS_DIR` 覆盖，`TRELLIS_SHARED_SESSIONS=0` 回退每实例一份。
 */
function sharedSessionsDir() {
  if (process.env.TRELLIS_SHARED_SESSIONS === '0') return null
  const configured = String(process.env.TRELLIS_SHARED_SESSIONS_DIR || '').trim()
  if (configured) return configured
  const home = process.env.HOME || process.env.USERPROFILE || ''
  return home ? path.join(home, '.config', 'trellis-board', 'plugin-sessions') : null
}

const systemIdCache = new Map()
function systemIdOf(pluginId) {
  if (systemIdCache.has(pluginId)) return systemIdCache.get(pluginId)
  const candidates = [
    // 状态目录里可能只有 module 覆盖；真正带 plugin.json 的通常是 user-plugins（web 实例取主工作树）。
    path.join(userPluginsDir, pluginId, 'plugin.json'),
    path.join(pluginsDir, pluginId, 'plugin.json'),
    path.join(appDir, 'plugins', pluginId, 'plugin.json'),
  ]
  let system = pluginId
  for (const file of candidates) {
    try {
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (doc && typeof doc.systemId === 'string' && doc.systemId.trim()) {
        system = doc.systemId.trim()
        break
      }
    } catch {
      // 换下一个候选目录。
    }
  }
  systemIdCache.set(pluginId, system)
  return system
}

const sharedSessions = sharedSessionsDir()
const legacySessionsFile = path.join(dataDir, 'local-sessions.json')
const sessions = createSessionStore({
  db: null,
  persistFile: legacySessionsFile,
  sharedDir: sharedSessions,
})
if (sharedSessions) {
  try {
    const imported = sessions.importLegacy(legacySessionsFile, { systemOf: systemIdOf })
    if (imported) logger.info('共享会话迁移完成', { imported, dir: sharedSessions })
  } catch (error) {
    logger.info('共享会话迁移失败', { error: error?.message })
  }
}
const runtime = createPluginRuntime({
  secretsStore,
  db,
  appDir,
  dataDir,
  pluginsDir,
  hostVersion: options.hostVersion,
  repositories,
  store: pluginStore,
  entriesProvider: () => buildRuntimeEntries(),
  orderWriter: (ordered, sorts) => updateOrderInStateFile(ordered, sorts),
  userProvider: () => ({
    userId: localActor.userId,
    ...localActor.user,
  }),
  actorContext: actors,
  localActor,
  sessionStore: sessions,
  sessionResolver: (userId, pluginId) => sessions.entryOf(userId, systemIdOf(pluginId)),
  logger,
  env: process.env,
})
const localSession = createLocalSessionHandler({
  sessions,
  actors,
  actor: localActor,
  userId: localUserId,
  secretsStore,
  forwardPanel,
  systemIdOf,
})

function sessionClaimOf(pluginId, result) {
  const status = Number(result?.status)
  if (status !== 401 && status !== 403) return null
  let body = result?.body
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body)
    } catch {
      body = null
    }
  }
  const reason = body?.detail?.reason || body?.reason || null
  if (reason !== 'connection-lost') return null
  const claim = localSession.invalidate({ pluginId, reason })
  if (!claim) return null
  runtime.supervisor.publish(
    'session/invalidated',
    {
      pluginId,
      system: systemIdOf(pluginId),
      account: maskAccount(claim.account ?? ''),
      reason,
    },
    { source: 'core' },
  )
  return claim
}

/** 面板点「重连」成功后广播，其他实例/面板可立即刷新。 */
function noteSessionRenewed(pluginId, method, body, result) {
  if (method !== 'POST' || Number(result?.status) >= 400) return null
  let payload = body
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload || '{}')
    } catch {
      payload = null
    }
  }
  if (payload?.auto !== true) return null
  const state = localSession.snapshot(pluginId)
  runtime.supervisor.publish(
    'session/renewed',
    {
      pluginId,
      system: systemIdOf(pluginId),
      account: maskAccount(state.record?.account ?? ''),
      expiresAt: state.record ? new Date(state.record.expiresAt).toISOString() : null,
    },
    { source: 'core' },
  )
  return state
}

let stopping = false
let server = null

function authorized(request) {
  const header = String(request.headers.authorization || '')
  const match = /^Bearer\s+(.+)$/i.exec(header)
  return Boolean(match && match[1].trim() === options.token)
}

function safeCompare(left, right) {
  const a = Buffer.from(String(left || ''))
  const b = Buffer.from(String(right || ''))
  return a.length === b.length && timingSafeEqual(a, b)
}

function loopbackHostname(value) {
  const hostname = String(value || '')
    .trim()
    .toLowerCase()
  return (
    hostname === '127.0.0.1' ||
    hostname === 'localhost' ||
    hostname === '::1' ||
    hostname === '[::1]'
  )
}

function validAgentHost(request) {
  const value = String(request.headers.host || '').trim()
  if (!value) return false
  try {
    return loopbackHostname(new URL(`http://${value}`).hostname)
  } catch {
    return false
  }
}

function validAgentOrigin(request) {
  const value = String(request.headers.origin || '').trim()
  if (!value) return true
  try {
    const origin = new URL(value)
    const address = server?.address()
    const expectedPort = address && typeof address === 'object' ? String(address.port) : ''
    return loopbackHostname(origin.hostname) && (!expectedPort || origin.port === expectedPort)
  } catch {
    return false
  }
}

function agentRequestId(request) {
  const supplied = String(request.headers['x-request-id'] || '').trim()
  return /^[a-zA-Z0-9._:-]{8,128}$/.test(supplied) ? supplied : randomUUID()
}

function syncAgentApiFile(port = server?.address()?.port) {
  if (!port) return
  let plugin = null
  try {
    const state = runtime.supervisor.plugins.get('witops-core')
    if (state?.status === 'running') {
      plugin = {
        url: `http://127.0.0.1:${port}/s/${options.secret}/witops-core/agent`,
        token: agentToken,
      }
    }
  } catch {
    plugin = null
  }
  const document = {
    schemaVersion: 1,
    plugins: plugin ? { 'witops-core': plugin } : {},
  }
  try {
    fs.mkdirSync(path.dirname(agentApiFile), { recursive: true })
    const temporary = `${agentApiFile}.${process.pid}.tmp`
    fs.writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    })
    fs.renameSync(temporary, agentApiFile)
    if (process.platform !== 'win32') fs.chmodSync(agentApiFile, 0o600)
  } catch (error) {
    logger.warn('写入 Agent API 发现文件失败', error)
  }
}

function removeAgentApiFile() {
  try {
    fs.rmSync(agentApiFile)
  } catch {
    // 文件可能尚未写入或已经被清理。
  }
}

async function handleAgentApi(request, response, pluginId, subPath, url) {
  const requestId = agentRequestId(request)
  const startedAt = Date.now()
  const method = String(request.method || 'GET').toUpperCase()
  let requestData = null
  let pluginVersion = 'unknown'
  let auditEnabled = false

  function recordAgentAudit({
    status,
    stage = 'request',
    result = status >= 200 && status < 300 ? 'success' : 'failed',
    upstreamCode = null,
    requirementCode = null,
    workitemCode = null,
    kind: kindHint = null,
  }) {
    const idempotencyKey =
      requestData?.idempotencyKey || String(url.searchParams.get('idempotencyKey') || '')
    const kindValue = kindHint || requestData?.kind || url.searchParams.get('kind') || 'unknown'
    const kind = ['task', 'bug', 'unknown'].includes(kindValue) ? kindValue : 'unknown'
    agentAudit.record({
      requestId,
      occurredAt: new Date().toISOString(),
      pluginVersion,
      method,
      endpoint: `/${subPath}`,
      kind,
      stage,
      result,
      httpStatus: status,
      upstreamCode,
      requirementCode,
      workitemCode,
      durationMs: Math.max(0, Date.now() - startedAt),
      idempotencyKeyPrefix: /^[A-Za-z0-9._:-]+$/.test(idempotencyKey)
        ? idempotencyKey.slice(0, 16)
        : null,
    })
  }

  function sendAgentError(status, payload, extraHeaders = {}) {
    if (auditEnabled) {
      recordAgentAudit({
        status,
        stage: String(payload?.code || 'request').toLowerCase(),
        result: 'failed',
        upstreamCode: payload?.code || null,
      })
    }
    sendJson(response, status, payload, extraHeaders)
  }

  if (!validAgentHost(request)) {
    sendAgentError(
      403,
      { error: 'Agent API 只接受 loopback Host', code: 'WITOPS_HOST_REJECTED', requestId },
      { 'x-request-id': requestId },
    )
    return
  }
  if (!validAgentOrigin(request)) {
    sendAgentError(
      403,
      { error: 'Agent API Origin 与当前插件宿主不匹配', code: 'WITOPS_ORIGIN_REJECTED', requestId },
      { 'x-request-id': requestId },
    )
    return
  }
  const auth = String(request.headers.authorization || '')
  const provided = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim() || ''
  if (!provided || !safeCompare(provided, agentToken)) {
    sendAgentError(
      401,
      { error: 'Agent API token 无效', code: 'WITOPS_AGENT_TOKEN_INVALID', requestId },
      { 'x-request-id': requestId },
    )
    return
  }
  if (!/^agent(?:\/[a-z0-9_-]+)*$/.test(subPath)) {
    sendAgentError(
      400,
      { error: 'Agent API 路径无效', code: 'WITOPS_AGENT_PATH_INVALID', requestId },
      { 'x-request-id': requestId },
    )
    return
  }
  auditEnabled = true
  const state = runtime.supervisor.plugins.get(pluginId)
  if (!state || state.status !== 'running') {
    sendAgentError(
      503,
      {
        error: 'WitOps 插件未启用，请在 Board 插件页启用并启动 witops-core',
        code: 'WITOPS_PLUGIN_NOT_ENABLED',
        requestId,
      },
      { 'x-request-id': requestId },
    )
    return
  }
  pluginVersion = state.manifest?.version || state.plugin?.version || state.version || 'unknown'
  let body = ''
  if (method !== 'GET' && method !== 'HEAD') {
    try {
      body = await readTextBody(request)
      try {
        const parsed = JSON.parse(body)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) requestData = parsed
      } catch {
        requestData = null
      }
    } catch (error) {
      sendAgentError(
        400,
        {
          error: error?.message || 'Agent API 请求体无效',
          code: 'WITOPS_AGENT_BODY_INVALID',
          requestId,
        },
        { 'x-request-id': requestId },
      )
      return
    }
  }
  try {
    const base = `http://${request.headers.host || '127.0.0.1'}/s/${options.secret}/${pluginId}`
    const sessionEntry = sessions.statusOf(localUserId, pluginId)
    const actorRef = sessionEntry ? actors.issue({ actor: localActor, pluginId }).ref : null
    const result = await runtime.supervisor.forwardHttp(state, {
      method,
      path: `/${subPath}${url.search || ''}`,
      headers: {
        'content-type': request.headers['content-type'] || 'application/json',
        'x-request-id': requestId,
        'x-trellis-base': base,
      },
      body,
      actorRef,
    })
    const status = Number.isInteger(result?.status) ? result.status : 200
    let responseBody = result?.body ?? null
    if (typeof responseBody === 'string') {
      try {
        responseBody = JSON.parse(responseBody)
      } catch {
        responseBody = null
      }
    }
    const fallbackStage =
      subPath === 'agent/status'
        ? 'status'
        : subPath === 'agent/requirement'
          ? 'requirement_resolved'
          : subPath.replace(/^agent\//, '').split('/')[0] || 'request'
    const { operation, stage } = extractAuditResponse({
      body: responseBody,
      headers: result?.headers,
      fallbackStage,
    })
    recordAgentAudit({
      status,
      stage,
      result: classifyAuditResult({ status, body: responseBody, operation }),
      upstreamCode: responseBody?.code || responseBody?.error?.code || null,
      requirementCode:
        requestData?.requirementCode ||
        url.searchParams.get('requirementCode') ||
        url.searchParams.get('code') ||
        operation?.requirementCode ||
        operation?.result?.requirementCode ||
        responseBody?.requirementCode ||
        responseBody?.requirement?.code ||
        null,
      workitemCode:
        operation?.result?.workitemCode ||
        operation?.result?.code ||
        responseBody?.workitemCode ||
        null,
      kind: operation?.kind || responseBody?.kind || null,
    })
    if (subPath === 'agent/status' && responseBody && typeof responseBody === 'object') {
      result.body = { ...responseBody, audit: agentAudit.status() }
    }
    writePluginResult(response, result, options.secret, options.panelPrefix, {
      'x-request-id': requestId,
    })
  } catch (error) {
    sendAgentError(
      Number.isInteger(error?.httpStatus) ? error.httpStatus : 502,
      {
        error: error?.message || 'Agent API 转发失败',
        code: 'WITOPS_AGENT_FORWARD_FAILED',
        requestId,
      },
      { 'x-request-id': requestId },
    )
  }
}

function eventsHandler(request, response) {
  const url = new URL(request.url || '/', 'http://127.0.0.1')
  const topics = String(url.searchParams.get('topics') || '')
    .split(',')
    .map((topic) => topic.trim())
    .filter(Boolean)
  const matches = (name) =>
    !topics.length || topics.some((topic) => name === topic || name.startsWith(`${topic}/`))
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store, no-transform',
    connection: 'keep-alive',
  })
  response.write(': connected\n\n')
  const lastEventId = Number(request.headers['last-event-id'])
  const write = (event) => {
    if (!event || !event.public || !matches(String(event.name || ''))) return
    response.write(`id: ${event.eventId}\ndata: ${JSON.stringify(event)}\n\n`)
  }
  if (Number.isFinite(lastEventId) && lastEventId > 0) {
    for (const event of runtime.supervisor.eventRing) {
      if (event.eventId > lastEventId) write(event)
    }
  }
  const unsubscribe = runtime.supervisor.onEvent(write)
  const heartbeat = setInterval(() => response.write(': ping\n\n'), EVENT_HEARTBEAT_MS)
  heartbeat.unref?.()
  const close = () => {
    clearInterval(heartbeat)
    unsubscribe()
  }
  request.on('close', close)
  response.on('close', close)
  response.on('error', close)
}

async function forwardPanel(
  pluginId,
  subPath,
  search,
  base,
  method = 'GET',
  body = '',
  headers = {},
  actorRef = null,
) {
  const state = runtime.supervisor.plugins.get(pluginId)
  if (!state) return { status: 404, body: { error: `未知插件: ${pluginId}` } }
  const result = await runtime.supervisor.forwardHttp(state, {
    method,
    path: `/${subPath}${search || ''}`,
    headers: { ...headers, ...(base ? { 'x-trellis-base': base } : {}) },
    body,
    actorRef,
  })
  return result && typeof result === 'object'
    ? result
    : { status: 502, body: { error: '插件返回无效响应' } }
}

function writePluginResult(response, result, secret, prefix = '', extraHeaders = {}) {
  const status = Number.isInteger(result?.status) ? result.status : 200
  const headers = result?.headers && typeof result.headers === 'object' ? result.headers : {}
  const body = result?.body ?? ''
  const type = String(headers['content-type'] || 'text/plain; charset=utf-8')
  const forwardedHeaders = {}
  for (const key of ['x-request-id', 'x-witops-stage']) {
    if (headers[key]) forwardedHeaders[key] = headers[key]
  }
  Object.assign(forwardedHeaders, extraHeaders)
  if (typeof body === 'object' && body !== null) {
    sendJson(response, status, body, forwardedHeaders)
    return
  }
  const text = String(body)
  const finalBody = type.includes('text/html') ? panelHtml(text, secret, prefix) : text
  if (response.headersSent) {
    response.destroy()
    return
  }
  response.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(finalBody),
    ...forwardedHeaders,
  })
  response.end(finalBody)
}

const PLUGIN_UI_ROOTS = [
  path.join(appDir, 'plugin-ui'),
  path.join(appDir, 'node_modules', '@trellis-board', 'server', 'plugin-ui'),
]

function servePluginUi(request, response, url) {
  const relative = url.pathname.slice('/plugin-ui/'.length)
  let file = null
  for (const root of PLUGIN_UI_ROOTS) {
    const candidate = safeJoin(root, relative)
    if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      file = candidate
      break
    }
  }
  if (!file) {
    sendJson(response, 404, { error: '静态资源不存在' })
    return
  }
  const body = fs.readFileSync(file)
  response.writeHead(200, {
    'content-type': contentTypeOf(file),
    'cache-control': 'no-store',
    'content-length': body.length,
  })
  if (request.method === 'HEAD') response.end()
  else response.end(body)
}

async function handleInternal(request, response, url, body) {
  if (url.pathname === '/internal/health') {
    sendJson(response, 200, { ok: true, pid: process.pid, audit: agentAudit.status() })
    return
  }
  if (url.pathname === '/internal/plugins' && request.method === 'GET') {
    sendJson(response, 200, { ...runtime.list(), running: true })
    return
  }
  if (url.pathname === '/internal/panels' && request.method === 'GET') {
    sendJson(response, 200, runtime.panels())
    return
  }
  if (url.pathname === '/internal/repositories') {
    if (request.method === 'GET') {
      sendJson(response, 200, { repositories })
      return
    }
    if (request.method === 'POST') {
      runtime.setRepositories(Array.isArray(body?.repositories) ? body.repositories : body)
      sendJson(response, 200, { ok: true, repositories })
      return
    }
  }
  if (url.pathname === '/internal/reload' && request.method === 'POST') {
    const result = await runtime.reload()
    syncAgentApiFile()
    sendJson(response, result.ok ? 200 : 400, result)
    return
  }
  if (url.pathname === '/internal/plugins/order' && request.method === 'POST') {
    try {
      sendJson(response, 200, { ok: true, plugins: runtime.supervisor.setOrder(body?.ids) })
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : '排序失败' })
    }
    return
  }
  const enabledMatch = /^\/internal\/plugins\/([^/]+)\/enabled$/.exec(url.pathname)
  if (enabledMatch && request.method === 'POST') {
    const id = decodeURIComponent(enabledMatch[1])
    if (typeof body?.enabled !== 'boolean') {
      sendJson(response, 400, { error: 'enabled 必须是布尔值' })
      return
    }
    const document = ensurePluginState()
    const entries = Array.isArray(document?.plugins) ? document.plugins : []
    const entry = entries.find((item) => item?.id === id)
    if (!entry) {
      sendJson(response, 404, { error: `未知插件: ${id}` })
      return
    }
    entry.enabled = body.enabled
    writeStateFileAtomic(stateFile, document)
    const reload = await runtime.reload()
    syncAgentApiFile()
    // reload 只处理入口变化；开关从关到开需要显式拉起。
    if (body.enabled) {
      try {
        await runtime.supervisor.startPlugin(id)
        syncAgentApiFile()
      } catch (error) {
        sendJson(response, 500, {
          ok: false,
          error: error instanceof Error ? error.message : '插件启动失败',
          ...runtime.list(),
          running: true,
          reload,
        })
        return
      }
    }
    sendJson(response, 200, { ok: true, ...runtime.list(), running: true, reload })
    return
  }
  const requestMatch = /^\/internal\/plugins\/([^/]+)\/request$/.exec(url.pathname)
  if (requestMatch && request.method === 'POST') {
    const id = decodeURIComponent(requestMatch[1])
    const state = runtime.supervisor.plugins.get(id)
    if (!state) {
      sendJson(response, 404, { error: `未知插件: ${id}` })
      return
    }
    const method = String(body?.method || 'GET').toUpperCase()
    const requestPath = String(body?.path || '')
    if (!requestPath.startsWith('/')) {
      sendJson(response, 400, { error: '插件请求路径必须以 / 开头' })
      return
    }
    if (requestPath === '/session') {
      const base = `http://${request.headers.host || '127.0.0.1'}`
      const result = await localSession.handle({
        pluginId: id,
        method,
        body: body?.body ?? {},
        base,
      })
      noteSessionRenewed(id, method, body?.body ?? {}, result)
      sendJson(response, 200, {
        ok: result.status >= 200 && result.status < 300,
        status: result.status,
        contentType: 'application/json',
        data: result.body ?? null,
      })
      return
    }
    // 自动登录入口只允许宿主内部调用；面板直接访问时隐藏 token。
    if (requestPath === '/session/auto') {
      sendJson(response, 404, { error: 'not found' })
      return
    }
    const result = await runtime.supervisor.forwardHttp(state, {
      method,
      path: requestPath,
      headers: {
        'content-type': 'application/json',
        'x-trellis-base': `http://${request.headers.host || '127.0.0.1'}`,
      },
      body: body?.body == null ? '' : JSON.stringify(body.body),
      actorRef: actors.issue({ actor: localActor, pluginId: id }).ref,
    })
    sessionClaimOf(id, result)
    const status = Number.isInteger(result?.status) ? result.status : 200
    const contentType = String(result?.headers?.['content-type'] || 'application/json')
    let data = result?.body ?? null
    if (typeof data === 'string' && contentType.includes('json')) {
      try {
        data = JSON.parse(data)
      } catch {
        /* 保留原始文本 */
      }
    }
    sendJson(response, 200, {
      ok: status >= 200 && status < 300,
      status,
      contentType,
      data,
    })
    return
  }
  const assetMatch = /^\/internal\/plugins\/([^/]+)\/asset$/.exec(url.pathname)
  if (assetMatch && request.method === 'GET') {
    const id = decodeURIComponent(assetMatch[1])
    const assetPath = String(url.searchParams.get('path') || '').replace(/^\/+/, '')
    if (!assetPath) {
      sendJson(response, 400, { error: '缺少 path 参数' })
      return
    }
    const base = `http://${request.headers.host || '127.0.0.1'}/s/${options.secret}/${id}`
    const result = await forwardPanel(id, assetPath, '', base)
    const bodyValue = result?.body ?? ''
    sendJson(response, 200, {
      status: Number.isInteger(result?.status) ? result.status : 200,
      contentType: String(result?.headers?.['content-type'] || 'application/octet-stream'),
      content: typeof bodyValue === 'string' ? bodyValue : JSON.stringify(bodyValue),
    })
    return
  }
  const admin = /^\/internal\/plugins\/([^/]+)\/(start|stop)$/.exec(url.pathname)
  if (admin && request.method === 'POST') {
    const id = decodeURIComponent(admin[1])
    const state = runtime.supervisor.plugins.get(id)
    if (!state) {
      sendJson(response, 404, { error: `未知插件: ${id}` })
      return
    }
    try {
      if (admin[2] === 'start') await runtime.supervisor.startPlugin(id)
      else await runtime.supervisor.stopPlugin(id)
      syncAgentApiFile()
      sendJson(response, 200, { ok: true, plugin: runtime.supervisor.describe(state) })
    } catch (error) {
      sendJson(response, 500, { error: error instanceof Error ? error.message : '操作失败' })
    }
    return
  }
  const logMatch = /^\/internal\/plugins\/([^/]+)\/logs$/.exec(url.pathname)
  if (logMatch && request.method === 'GET') {
    const id = decodeURIComponent(logMatch[1])
    try {
      sendJson(response, 200, runtime.supervisor.getLogs(id, url.searchParams.get('tail') || 200))
    } catch (error) {
      sendJson(response, 404, { error: error instanceof Error ? error.message : '未知插件' })
    }
    return
  }
  if (url.pathname === '/internal/shutdown' && request.method === 'POST') {
    sendJson(response, 200, { ok: true })
    void shutdown()
    return
  }
  sendJson(response, 404, { error: '未知的内部接口' })
}

async function handle(request, response) {
  const url = new URL(request.url || '/', 'http://127.0.0.1')

  if (url.pathname.startsWith('/plugin-ui/')) {
    servePluginUi(request, response, url)
    return
  }

  // A2A 客户端只认识 loopback 根路径；插件自己校验自动签发的 Bearer token。
  if (
    url.pathname === '/a2a' ||
    url.pathname === '/.well-known/agent-card.json' ||
    url.pathname === '/.well-known/agent.json'
  ) {
    const state = runtime.supervisor.plugins.get('a2a-intake')
    if (!state || state.status !== 'running') {
      sendJson(response, 404, { error: 'a2a-intake 插件未启用' })
      return
    }
    const body =
      request.method === 'GET' || request.method === 'HEAD' ? '' : await readTextBody(request)
    const headers = {
      'content-type': request.headers['content-type'] || 'application/json',
      'x-trellis-base': `http://${request.headers.host || '127.0.0.1'}`,
    }
    if (request.headers.authorization) headers.authorization = request.headers.authorization
    try {
      const result = await runtime.supervisor.forwardHttp(state, {
        method: request.method,
        path: `${url.pathname}${url.search}`,
        headers,
        body,
      })
      writePluginResult(response, result, options.secret, options.panelPrefix)
    } catch (error) {
      sendJson(response, Number.isInteger(error?.httpStatus) ? error.httpStatus : 502, {
        error: error?.message || 'A2A 转发失败',
      })
    }
    return
  }

  const secretPrefix = `/s/${options.secret}/`
  if (url.pathname.startsWith(secretPrefix)) {
    const remainder = url.pathname.slice(secretPrefix.length)
    if (remainder === '__events') {
      eventsHandler(request, response)
      return
    }
    const slash = remainder.indexOf('/')
    const pluginId = decodeURIComponent(slash < 0 ? remainder : remainder.slice(0, slash))
    const subPath = slash < 0 ? '' : remainder.slice(slash + 1)
    if (!pluginId || !subPath) {
      sendJson(response, 404, { error: '面板资源路径无效' })
      return
    }
    if (pluginId === 'witops-core' && (subPath === 'agent' || subPath.startsWith('agent/'))) {
      await handleAgentApi(request, response, pluginId, subPath, url)
      return
    }
    const base = `http://${request.headers.host || '127.0.0.1'}/s/${options.secret}/${pluginId}`
    const method = String(request.method || 'GET').toUpperCase()
    const body = method === 'GET' || method === 'HEAD' ? '' : await readTextBody(request)
    const headers = {}
    if (request.headers['content-type']) headers['content-type'] = request.headers['content-type']
    if (subPath === 'session') {
      const result = await localSession.handle({ pluginId, method, body, base })
      noteSessionRenewed(pluginId, method, body, result)
      writePluginResult(response, result, options.secret, options.panelPrefix)
      return
    }
    // 自动登录入口只允许宿主内部调用；面板直接访问时隐藏 token。
    if (subPath === 'session/auto') {
      sendJson(response, 404, { error: 'not found' })
      return
    }
    const actorRef =
      subPath === 'app' || subPath.startsWith('app/') || subPath.startsWith('session/')
        ? actors.issue({ actor: localActor, pluginId }).ref
        : null
    const result = await forwardPanel(
      pluginId,
      subPath,
      url.search,
      base,
      method,
      body,
      headers,
      actorRef,
    )
    sessionClaimOf(pluginId, result)
    writePluginResult(response, result, options.secret, options.panelPrefix)
    return
  }

  if (!authorized(request)) {
    sendJson(response, 401, { error: '未授权访问本机插件宿主' })
    return
  }

  if (url.pathname.startsWith('/internal/')) {
    const body =
      request.method === 'GET' || request.method === 'HEAD' ? {} : await readJsonBody(request)
    await handleInternal(request, response, url, body)
    return
  }

  // 桌面端桌面插件请求走 /api/plugins/<id>/session（Tauri desktop_plugin_request 拼的路径），
  // 必须在 runtime.handleHttp 之前拦下：插件本身没有 /session 路由，登录态由宿主会话层管理。
  const apiSessionMatch = /^\/api\/plugins\/([^/]+)\/(session(?:\/auto)?)$/.exec(url.pathname)
  if (apiSessionMatch) {
    const pluginId = decodeURIComponent(apiSessionMatch[1])
    if (apiSessionMatch[2] === 'session/auto') {
      sendJson(response, 404, { error: 'not found' })
      return
    }
    const base = `http://${request.headers.host || '127.0.0.1'}/s/${options.secret}/${pluginId}`
    const method = String(request.method || 'GET').toUpperCase()
    const body = method === 'GET' || method === 'HEAD' ? '' : await readTextBody(request)
    const result = await localSession.handle({ pluginId, method, body, base })
    noteSessionRenewed(pluginId, method, body, result)
    writePluginResult(response, result, options.secret, options.panelPrefix)
    return
  }

  if (url.pathname.startsWith('/api/')) {
    const handled = await runtime.handleHttp({
      request,
      response,
      url,
      sendJson,
    })
    if (!handled) sendJson(response, 404, { error: '未知插件接口' })
    return
  }

  sendJson(response, 404, { error: '未知路径' })
}

async function shutdown() {
  if (stopping) return
  stopping = true
  removeAgentApiFile()
  await agentAudit.stop()
  actors.stop()
  sessions.stop()
  try {
    server?.close()
  } catch {
    /* 已经关闭 */
  }
  try {
    await runtime.stop()
  } catch (error) {
    process.stderr.write(`[desktop-plugin-host] 停止插件失败: ${error?.message || error}\n`)
  }
  try {
    db.close()
  } catch {
    /* 连接可能已关闭 */
  }
  setTimeout(() => process.exit(0), 20).unref?.()
}

process.on('SIGTERM', () => void shutdown())
process.on('SIGINT', () => void shutdown())
process.on('unhandledRejection', (error) => {
  process.stderr.write(`[desktop-plugin-host] 未处理的 Promise 拒绝: ${error?.stack || error}\n`)
})
process.on('uncaughtException', (error) => {
  process.stderr.write(`[desktop-plugin-host] 未捕获异常: ${error?.stack || error}\n`)
  void shutdown()
})

try {
  await runtime.load()
  await runtime.start()
  server = http.createServer((request, response) => {
    handle(request, response).catch((error) => {
      if (response.headersSent) {
        response.destroy()
        return
      }
      sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) })
    })
  })
  server.listen(options.port, options.host, () => {
    const address = server.address()
    syncAgentApiFile(address?.port)
    agentAudit.start()
    const payload = { event: 'ready', port: address.port, pid: process.pid }
    process.stdout.write(`${JSON.stringify(payload)}\n`)
  })
} catch (error) {
  process.stderr.write(`[desktop-plugin-host] 启动失败: ${error?.stack || error}\n`)
  process.exit(1)
}
