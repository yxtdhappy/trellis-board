#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const PLUGIN_ID = 'witops-core'
const VALUE_FLAGS = new Set([
  '--code',
  '--file',
  '--format',
  '--discovery',
  '--idempotency-key',
  '--payload-hash',
  '--task-key',
  '--kind',
  '--product-id',
  '--project-id',
  '--query',
])
const BOOLEAN_FLAGS = new Set(['--confirm', '--help'])

class CliError extends Error {
  constructor(exitCode, code, message) {
    super(message)
    this.exitCode = exitCode
    this.code = code
  }
}

function usage() {
  return `Usage:
  witops-agent.mjs status
  witops-agent.mjs requirement --code R37097
  witops-agent.mjs catalog projects [--kind product|project]
  witops-agent.mjs catalog modules (--product-id ID | --project-id ID)
  witops-agent.mjs catalog users [--query TEXT]
  witops-agent.mjs catalog dictionaries [--kind task|bug]
  witops-agent.mjs catalog flows [--kind task|bug]
  witops-agent.mjs preview --file payload.json
  witops-agent.mjs create --file payload.json --confirm --idempotency-key KEY --payload-hash HASH
  witops-agent.mjs result --idempotency-key KEY
  witops-agent.mjs link-retry --idempotency-key KEY [--task-key KEY]

Every command accepts --format json|markdown and --discovery FILE.
`
}

function parseArgs(argv) {
  if (argv.length === 0 || argv.includes('--help')) {
    return { help: true, command: argv[0] ?? null, format: 'json' }
  }
  const command = argv[0]
  const catalog = command === 'catalog'
  const subcommand = catalog ? argv[1] : null
  const start = catalog ? 2 : 1
  const options = {}
  for (let index = start; index < argv.length; index += 1) {
    const flag = argv[index]
    if (BOOLEAN_FLAGS.has(flag)) {
      options[flag.slice(2)] = true
      continue
    }
    if (!VALUE_FLAGS.has(flag)) {
      throw new CliError(2, 'INVALID_ARGUMENT', `不支持的参数: ${flag}`)
    }
    const value = argv[++index]
    if (value === undefined || value.startsWith('--')) {
      throw new CliError(2, 'INVALID_ARGUMENT', `缺少参数值: ${flag}`)
    }
    const key = flag.slice(2)
    if (options[key] !== undefined) {
      throw new CliError(2, 'INVALID_ARGUMENT', `参数重复: ${flag}`)
    }
    options[key] = value
  }
  const format = options.format ?? 'json'
  if (format !== 'json' && format !== 'markdown') {
    throw new CliError(2, 'INVALID_ARGUMENT', '--format 只能是 json 或 markdown')
  }
  return { help: false, command, subcommand, options, format }
}

function discoveryCandidates(explicit) {
  if (explicit) return [path.resolve(explicit)]
  if (process.env.TRELLIS_AGENT_API_FILE) {
    return [path.resolve(process.env.TRELLIS_AGENT_API_FILE)]
  }
  const candidates = []
  if (process.env.LOCALAPPDATA) {
    candidates.push(
      path.join(process.env.LOCALAPPDATA, 'TrellisBoard', 'data', 'plugin-agent-api.json'),
    )
  }
  if (process.env.TRELLIS_DESKTOP_HOME) {
    candidates.push(path.join(process.env.TRELLIS_DESKTOP_HOME, 'plugin-agent-api.json'))
  }
  candidates.push(path.join(process.cwd(), 'plugin-agent-api.json'))
  candidates.push(path.join(process.cwd(), '.trellis', 'plugin-agent-api.json'))
  return [...new Set(candidates)]
}

function loopbackHostname(hostname) {
  return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(String(hostname).toLowerCase())
}

function readDiscovery(explicit) {
  const candidates = discoveryCandidates(explicit)
  const file = candidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile()
    } catch {
      return false
    }
  })
  if (!file) {
    throw new CliError(
      3,
      'PLUGIN_DISABLED',
      '未找到 plugin-agent-api.json，请先在 Board 插件页启用 witops-core',
    )
  }
  let document
  try {
    document = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    throw new CliError(3, 'DISCOVERY_INVALID', 'plugin-agent-api.json 无法读取或格式无效')
  }
  const plugin = document?.plugins?.[PLUGIN_ID]
  if (!plugin?.url || !plugin?.token) {
    throw new CliError(
      3,
      'PLUGIN_DISABLED',
      'witops-core 当前未启用或未运行，请先在 Board 插件页启用插件',
    )
  }
  let url
  try {
    url = new URL(plugin.url)
  } catch {
    throw new CliError(3, 'DISCOVERY_INVALID', 'witops-core 本机 API 地址无效')
  }
  if (!['http:', 'https:'].includes(url.protocol) || !loopbackHostname(url.hostname)) {
    throw new CliError(3, 'DISCOVERY_INVALID', '拒绝调用非 loopback 的 witops-core API')
  }
  return { file, url: url.href.replace(/\/$/, ''), token: String(plugin.token) }
}

async function apiRequest(discovery, method, endpoint, body) {
  const requestId = randomUUID()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30_000)
  timer.unref?.()
  try {
    const response = await fetch(`${discovery.url}${endpoint}`, {
      method,
      headers: {
        authorization: `Bearer ${discovery.token}`,
        accept: 'application/json',
        'content-type': 'application/json',
        'x-request-id': requestId,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: controller.signal,
    })
    const text = await response.text()
    let data
    try {
      data = text ? JSON.parse(text) : {}
    } catch {
      data = { error: text || '本机插件返回了非 JSON 响应' }
    }
    return {
      status: response.status,
      data,
      requestId: response.headers.get('x-request-id') || data?.requestId || requestId,
    }
  } catch (error) {
    throw new CliError(
      3,
      'PLUGIN_UNREACHABLE',
      `无法连接本机 witops-core API：${error?.name === 'AbortError' ? '请求超时' : error.message}`,
    )
  } finally {
    clearTimeout(timer)
  }
}

function required(options, key, code = 'INVALID_ARGUMENT') {
  const value = String(options[key] ?? '').trim()
  if (!value) throw new CliError(2, code, `缺少 --${key}`)
  return value
}

function requirementCode(value) {
  const code = String(value ?? '').trim()
  if (!/^R\d+$/.test(code)) throw new CliError(2, 'INVALID_REQUIREMENT', '需求号必须是 R 加数字')
  return code
}

function readPayload(file) {
  let payload
  try {
    payload = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'))
  } catch {
    throw new CliError(2, 'INVALID_PAYLOAD', 'payload 文件不存在或不是合法 JSON')
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new CliError(2, 'INVALID_PAYLOAD', 'payload 必须是 JSON 对象')
  }
  if (payload.kind !== 'task' && payload.kind !== 'bug') {
    throw new CliError(2, 'INVALID_PAYLOAD', 'payload.kind 只能是 task 或 bug')
  }
  payload.requirementCode = requirementCode(payload.requirementCode)
  if (!payload.fields || typeof payload.fields !== 'object' || Array.isArray(payload.fields)) {
    throw new CliError(2, 'INVALID_PAYLOAD', 'payload.fields 必须是对象')
  }
  const forbidden = /^(?:password|passwd|token|authorization|cookie|access_token|refresh_token)$/i
  const walk = (value) => {
    if (!value || typeof value !== 'object') return
    for (const [key, child] of Object.entries(value)) {
      if (forbidden.test(key)) {
        throw new CliError(2, 'CREDENTIAL_FIELD_REJECTED', `payload 不允许包含凭据字段: ${key}`)
      }
      walk(child)
    }
  }
  walk(payload)
  return payload
}

function responseExitCode(status, data) {
  if (status === 401) return 4
  if (status === 400) return 2
  const operationStage = data?.operation?.stage ?? data?.stage
  if (
    status === 202 ||
    data?.retryable === true ||
    ['saveUnknown', 'flowStartUnknown', 'flowStartFailed', 'verifyPending', 'linkPending'].includes(
      operationStage,
    )
  ) {
    return 5
  }
  if (status >= 400 || data?.ok === false || operationStage === 'failed') return 6
  return 0
}

function apiError(result) {
  if (
    result.status === 202 ||
    result.data?.pending === true ||
    ['saveUnknown', 'flowStartUnknown', 'flowStartFailed', 'verifyPending', 'linkPending'].includes(
      result.data?.operation?.stage ?? result.data?.stage,
    )
  ) {
    return null
  }
  if (result.status < 400 && result.data?.ok !== false) return null
  const code = String(
    result.data?.code || (result.status === 401 ? 'WITOPS_NOT_LOGGED_IN' : 'API_ERROR'),
  )
  const message =
    result.data?.error ||
    result.data?.hint ||
    (result.status === 401
      ? '尚未登录 WitOps，请先在 Board 的 WitOps 面板登录'
      : `witops-core 请求失败（HTTP ${result.status}）`)
  const pluginUnavailable = /插件未运行|插件未启用|plugin host/i.test(`${code} ${message}`)
  const localHostUnauthorized =
    result.status === 401 &&
    (code === 'WITOPS_AGENT_TOKEN_INVALID' ||
      /Agent API token 无效|本机插件宿主|plugin host/i.test(`${code} ${message}`))
  const exitCode =
    pluginUnavailable || localHostUnauthorized
      ? 3
      : result.status === 401
        ? 4
        : result.status === 400
          ? 2
          : result.status === 202
            ? 5
            : responseExitCode(result.status, result.data)
  return { exitCode, code, message }
}

function printResult(format, payload) {
  if (format === 'markdown') {
    process.stdout.write(
      `# WitOps Agent\n\n\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\`\n`,
    )
    return
  }
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
}

async function execute(parsed) {
  if (parsed.help) {
    process.stdout.write(usage())
    return 0
  }
  const { command, subcommand, options } = parsed
  if (
    !['status', 'requirement', 'catalog', 'preview', 'create', 'result', 'link-retry'].includes(
      command,
    )
  ) {
    throw new CliError(2, 'INVALID_COMMAND', `未知命令: ${command}`)
  }

  let request
  if (command === 'status') {
    const discovery = readDiscovery(options.discovery)
    request = await apiRequest(discovery, 'GET', '/status')
    const result = { status: request.status, data: request.data, requestId: request.requestId }
    printResult(parsed.format, result.data)
    const error = apiError(request)
    return request.data?.authenticated === false
      ? 4
      : (error?.exitCode ?? responseExitCode(request.status, request.data))
  }
  if (command === 'requirement') {
    const discovery = readDiscovery(options.discovery)
    const code = requirementCode(required(options, 'code'))
    request = await apiRequest(discovery, 'GET', `/requirement?code=${encodeURIComponent(code)}`)
  } else if (command === 'catalog') {
    const discovery = readDiscovery(options.discovery)
    if (subcommand === 'projects') {
      const params = new URLSearchParams()
      if (options.kind) params.set('kind', options.kind)
      request = await apiRequest(discovery, 'GET', `/catalog/projects?${params}`)
    } else if (subcommand === 'modules') {
      const params = new URLSearchParams()
      if (Boolean(options['product-id']) === Boolean(options['project-id'])) {
        throw new CliError(2, 'INVALID_ARGUMENT', 'catalog modules 需要且只能指定一个项目或产品 ID')
      }
      if (options['product-id']) params.set('productId', options['product-id'])
      if (options['project-id']) params.set('projectId', options['project-id'])
      request = await apiRequest(discovery, 'GET', `/catalog/modules?${params}`)
    } else if (subcommand === 'users') {
      const params = new URLSearchParams()
      if (options.query) params.set('query', options.query)
      request = await apiRequest(discovery, 'GET', `/catalog/users?${params}`)
    } else if (subcommand === 'dictionaries') {
      const params = new URLSearchParams()
      if (options.kind) params.set('kind', options.kind)
      request = await apiRequest(discovery, 'GET', `/catalog/dictionaries?${params}`)
    } else if (subcommand === 'flows') {
      const params = new URLSearchParams()
      if (options.kind) params.set('kind', options.kind)
      request = await apiRequest(discovery, 'GET', `/flows?${params}`)
    } else {
      throw new CliError(
        2,
        'INVALID_COMMAND',
        'catalog 需要 projects/modules/users/dictionaries/flows',
      )
    }
  } else if (command === 'preview') {
    const payload = readPayload(required(options, 'file'))
    const discovery = readDiscovery(options.discovery)
    request = await apiRequest(discovery, 'POST', '/preview', payload)
  } else if (command === 'create') {
    const payload = readPayload(required(options, 'file'))
    if (!options.confirm)
      throw new CliError(2, 'CONFIRMATION_REQUIRED', 'create 必须显式指定 --confirm')
    const idempotencyKey = required(options, 'idempotency-key')
    const payloadHash = required(options, 'payload-hash')
    if (!/^sha256:[0-9a-f]{64}$/i.test(payloadHash)) {
      throw new CliError(2, 'INVALID_ARGUMENT', '--payload-hash 格式无效')
    }
    const discovery = readDiscovery(options.discovery)
    request = await apiRequest(discovery, 'POST', '/create', {
      ...payload,
      confirm: true,
      idempotencyKey,
      payloadHash,
    })
  } else if (command === 'result') {
    const key = required(options, 'idempotency-key')
    const discovery = readDiscovery(options.discovery)
    request = await apiRequest(
      discovery,
      'GET',
      `/operation?idempotencyKey=${encodeURIComponent(key)}`,
    )
  } else {
    const key = required(options, 'idempotency-key')
    const discovery = readDiscovery(options.discovery)
    request = await apiRequest(discovery, 'POST', '/link', {
      idempotencyKey: key,
      ...(options['task-key'] ? { taskKey: options['task-key'] } : {}),
    })
  }

  const result = {
    ...request.data,
    requestId: request.data?.requestId || request.requestId,
  }
  printResult(parsed.format, result)
  const error = apiError(request)
  return error?.exitCode ?? responseExitCode(request.status, request.data)
}

let parsed
try {
  parsed = parseArgs(process.argv.slice(2))
  process.exitCode = await execute(parsed)
} catch (error) {
  const known = error instanceof CliError
  const payload = {
    ok: false,
    code: known ? error.code : 'CLI_ERROR',
    error: String(error?.message || error),
  }
  printResult(parsed?.format ?? 'json', payload)
  process.exitCode = known ? error.exitCode : 6
}
