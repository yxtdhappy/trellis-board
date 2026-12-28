/**
 * 通用 ACP 会话派发（acp.dispatch capability）。
 *
 * 与 Trellis 任务派发（dispatch.js 的 task 队列）完全独立：不读写任务，
 * 只接收调用方的 cwd / prompt / mcpServers / env / timeoutMs / allowedWriteGlobs，
 * 通过 AcpClient.newSession({ cwd, mcpServers }) 注入 MCP，运行后做写入白名单校验。
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { AcpClient } from './acp-client.js'

const MAX_RECORDS = 200
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 6 * 60 * 60_000
const DEFAULT_IGNORED_WRITE_GLOBS = [
  '.playwright-mcp/**',
  '**/.playwright-mcp/**',
  '**/.auth/**',
  'test-results/**',
  '**/test-results/**',
  'playwright-report/**',
  '**/playwright-report/**',
  'trace*/**',
  '**/trace*/**',
]

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeMcpServers(raw) {
  if (!Array.isArray(raw)) return []
  const servers = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const name = text(item.name)
    const command = text(item.command)
    if (!name || !command) continue
    const args = Array.isArray(item.args) ? item.args.map(String) : []
    const env =
      item.env && typeof item.env === 'object'
        ? Object.fromEntries(Object.entries(item.env).map(([k, v]) => [k, String(v)]))
        : undefined
    servers.push({ name, command, args, ...(env ? { env } : {}) })
  }
  return servers
}

/**
 * opencode 2.6.x 的 ACP `session/new` 不解析 `mcpServers` 参数（实测：会话内 tools 里
 * 看不到传进去的 MCP 工具），只能靠配置文件里的 `mcp` 段挂载。这里把调用方传的
 * mcpServers 翻译成 opencode 的 mcp 配置对象，由 start() 写进 OPENCODE_CONFIG_CONTENT，
 * 避免去改写用户工作区里的 opencode.json。
 */
export function opencodeMcpConfig(mcpServers = [], agent = '', command = '') {
  const servers = Array.isArray(mcpServers) ? mcpServers : []
  if (!servers.length) return null
  const isOpencode =
    String(agent || '').toLowerCase() === 'opencode' || /opencode/i.test(String(command || ''))
  if (!isOpencode) return null
  const mcp = {}
  for (const server of servers) {
    const name = text(server?.name)
    const cmd = text(server?.command)
    if (!name || !cmd) continue
    const args = Array.isArray(server.args) ? server.args.map(String) : []
    mcp[name] = {
      type: 'local',
      command: [cmd, ...args],
      enabled: true,
    }
  }
  return Object.keys(mcp).length ? mcp : null
}

/** 合并注入到调用方已有的 OPENCODE_CONFIG_CONTENT（若有），保留其它字段。 */
export function withOpencodeMcpEnv(env = {}, mcp = null) {
  if (!mcp) return env
  const existing = text(env.OPENCODE_CONFIG_CONTENT)
  let merged = { mcp }
  if (existing) {
    try {
      const parsed = JSON.parse(existing)
      if (parsed && typeof parsed === 'object') {
        merged = { ...parsed, mcp: { ...(parsed.mcp || {}), ...mcp } }
      }
    } catch {
      // 非 JSON 无法合并，直接用本次注入的 mcp 配置。
    }
  }
  return { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify(merged) }
}

function normalizeEnv(raw) {
  if (!raw || typeof raw !== 'object') return {}
  return Object.fromEntries(
    Object.entries(raw)
      .filter(([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
      .map(([key, value]) => [key, String(value)]),
  )
}

function normalizeGlobs(raw) {
  if (!Array.isArray(raw)) return []
  return raw.map((item) => text(String(item ?? ''))).filter(Boolean)
}

/** 极简 glob → RegExp：支持 `**`、`*`、`?`，路径统一用 `/` 分隔、相对仓库根。 */
export function globToRegExp(glob) {
  const normalized = String(glob).replaceAll('\\', '/').replace(/^\.\//, '')
  let source = '^'
  for (let i = 0; i < normalized.length; i += 1) {
    const char = normalized[i]
    if (char === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          source += '(?:.*/)?'
          i += 2
        } else {
          source += '.*'
          i += 1
        }
      } else {
        source += '[^/]*'
      }
    } else if (char === '?') {
      source += '[^/]'
    } else if ('.+^${}()|[]\\'.includes(char)) {
      source += `\\${char}`
    } else {
      source += char
    }
  }
  source += '$'
  return new RegExp(source)
}

export function matchWriteGlobs(files, globs) {
  if (!globs.length) return []
  const regexes = globs.map((glob) => globToRegExp(glob))
  return files.filter((file) => !regexes.some((regex) => regex.test(file)))
}

function runGit(cwd, args) {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...args], { timeout: 15_000 }, (error, stdout) => {
      if (error) {
        resolve({ ok: false, error: error.message, lines: [] })
        return
      }
      const lines = String(stdout || '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
      resolve({ ok: true, lines })
    })
  })
}

async function changedFiles(cwd) {
  const tracked = await runGit(cwd, ['diff', '--name-only'])
  const staged = await runGit(cwd, ['diff', '--cached', '--name-only'])
  const untracked = await runGit(cwd, ['ls-files', '--others', '--exclude-standard'])
  if (!tracked.ok) return { ok: false, error: tracked.error, files: [] }
  const files = [...new Set([...tracked.lines, ...staged.lines, ...untracked.lines])].sort()
  return { ok: true, files }
}

function fingerprintFile(cwd, relativePath) {
  const full = path.join(cwd, relativePath)
  try {
    const stat = fs.statSync(full)
    if (stat.isDirectory()) return '__DIR__'
    return createHash('sha256').update(fs.readFileSync(full)).digest('hex')
  } catch {
    return '__DELETED__'
  }
}

/** 运行前拍下工作区脆文件指纹，避免把开发者已有的未提交改动误判为 Agent 违规写入。 */
async function captureWorkspaceBaseline(cwd) {
  const diff = await changedFiles(cwd)
  if (!diff.ok) return { ok: false, error: diff.error, fingerprints: new Map() }
  return {
    ok: true,
    fingerprints: new Map(diff.files.map((file) => [file, fingerprintFile(cwd, file)])),
  }
}

/** 只保留本次运行期间新增或内容发生变化的文件（含基线里存在、现在被还原/删除的文件）。 */
async function computeDeltaFiles(cwd, baseline) {
  const diff = await changedFiles(cwd)
  if (!diff.ok || !baseline?.ok) {
    return { ok: false, error: diff.error || baseline?.error || 'git 不可用', files: [] }
  }
  const current = new Set(diff.files)
  const delta = new Set()
  for (const file of diff.files) {
    if (!baseline.fingerprints.has(file)) {
      delta.add(file)
    } else if (baseline.fingerprints.get(file) !== fingerprintFile(cwd, file)) {
      delta.add(file)
    }
  }
  for (const file of baseline.fingerprints.keys()) {
    if (!current.has(file)) delta.add(file)
  }
  return { ok: true, files: [...delta].sort() }
}

export function resolveCommandArgs({ paramsArgs, configArgs, agent, explicitCommand }) {
  if (Array.isArray(paramsArgs)) return paramsArgs.map(String)
  if (Array.isArray(configArgs) && configArgs.length > 0) return configArgs
  // 零配置自动发现 opencode 时必须以 `opencode acp` 启动 ACP 服务端。
  if (!explicitCommand && String(agent || '') === 'opencode') return ['acp']
  return []
}

export function createGenericDispatcher({ ctx, config, ensureCommand, resolveCommand }) {
  const records = new Map()

  function prune() {
    if (records.size <= MAX_RECORDS) return
    const finished = [...records.values()]
      .filter((record) => record.finishedAt)
      .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
    while (records.size > MAX_RECORDS && finished.length) {
      records.delete(finished.shift().runId)
    }
  }

  function snapshot(record) {
    return {
      runId: record.runId,
      taskKey: record.taskKey,
      status: record.status,
      agent: record.agent,
      command: record.command,
      cwd: record.cwd,
      mcpServers: record.mcpServers.map((item) => item.name),
      sessionId: record.sessionId,
      stopReason: record.stopReason,
      error: record.error,
      summary: record.summary,
      timeoutMs: record.timeoutMs,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      durationMs: record.durationMs,
      stats: {
        updates: record.updates,
        toolCalls: record.toolCalls,
        durationMs: record.durationMs,
      },
      allowedWriteGlobs: record.allowedWriteGlobs,
      changedFiles: record.changedFiles,
    }
  }

  function status() {
    ensureCommand()
    const active = [...records.values()].filter((record) => record.status === 'running')
    return {
      configured: Boolean(config.command),
      agent: config.agent,
      command: config.command,
      maxConcurrent: config.maxConcurrent,
      runTimeoutMs: config.runTimeoutMs,
      active: active.map((record) => ({ runId: record.runId, cwd: record.cwd })),
    }
  }

  async function start(params = {}) {
    ensureCommand()
    const prompt = text(params.prompt)
    if (!prompt) {
      const error = new Error('acp.dispatch runs.start 缺少 prompt')
      error.status = 400
      throw error
    }
    const cwd = text(params.cwd) || text(config.cwd) || process.cwd()
    const command = text(params.command) || config.command || resolveCommand(params.agent)
    if (!command) {
      const error = new Error('acp.dispatch 没有可用的 Agent 命令')
      error.status = 503
      throw error
    }
    const timeoutMsRaw = Number(params.timeoutMs)
    const timeoutMs = Number.isFinite(timeoutMsRaw)
      ? Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, timeoutMsRaw))
      : config.runTimeoutMs
    const mcpServers = normalizeMcpServers(params.mcpServers)
    const agentName = text(params.agent) || config.agent
    const env = withOpencodeMcpEnv(
      normalizeEnv(params.env),
      opencodeMcpConfig(mcpServers, agentName, command),
    )
    const globs = normalizeGlobs(params.allowedWriteGlobs)
    const ignoredGlobs = [...DEFAULT_IGNORED_WRITE_GLOBS, ...normalizeGlobs(params.ignoredWriteGlobs)]
    const label = text(params.label) || 'custom'
    const taskKey = text(params.taskKey) || `acp-dispatch::custom/${label}/${Date.now()}`
    const request = {
      agent: text(params.agent) || config.agent,
      command,
      cwd,
      source: 'capability:acp.dispatch',
      mcpServers: mcpServers.map((item) => item.name),
      env: Object.keys(env),
      timeoutMs,
      allowedWriteGlobs: globs,
    }
    const started = await ctx.runs.start({ taskKey, request })
    if (!started.started) {
      const error = new Error('该 taskKey 已有活动运行')
      error.status = 409
      throw error
    }
    const runId = started.runId
    const record = {
      runId,
      taskKey,
      status: 'running',
      agent: request.agent,
      command,
      cwd,
      commandArgs: resolveCommandArgs({
        paramsArgs: params.args,
        configArgs: config.args,
        agent: request.agent,
        explicitCommand: text(params.command) || (config.args?.length ? 'configured' : ''),
      }),
      permission: params.permission && typeof params.permission === 'object'
        ? params.permission
        : config.permission,
      mcpServers,
      env,
      timeoutMs,
      prompt,
      sessionId: null,
      stopReason: null,
      error: null,
      summary: null,
      updates: 0,
      toolCalls: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
      allowedWriteGlobs: { enforced: globs.length > 0, globs, ignoredGlobs, violations: [] },
      changedFiles: [],
      client: null,
      cancelRequested: false,
    }
    records.set(runId, record)
    prune()
    execute(record).catch((failure) => {
      ctx.log.error('acp.dispatch 通用派发异常', { runId, message: failure.message })
    })
    return {
      runId,
      taskKey,
      status: record.status,
      started: true,
      mcpServers: record.mcpServers.map((item) => item.name),
      allowedWriteGlobs: record.allowedWriteGlobs,
    }
  }

  async function execute(record) {
    const client = new AcpClient({
      command: record.command,
      args: record.commandArgs,
      cwd: record.cwd,
      env: record.env,
      permission: record.permission,
      runTimeoutMs: record.timeoutMs,
      idleTimeoutMs: config.idleTimeoutMs,
      toolStallTimeoutMs: config.toolStallTimeoutMs,
      log: (level, message, fields) => ctx.log[level]?.(message, fields),
      onUpdate: () => {
        record.updates += 1
      },
    })
    record.client = client
    let outcome = 'succeeded'
    const baseline = record.allowedWriteGlobs.enforced
      ? await captureWorkspaceBaseline(record.cwd)
      : null
    try {
      client.start()
      await client.initialize()
      const opened = await client.newSession({ cwd: record.cwd, mcpServers: record.mcpServers })
      record.sessionId = opened?.sessionId ?? client.sessionId
      await ctx.runs
        .progress(record.runId, {
          result: snapshot(record),
        })
        .catch(() => {})
      const result = await client.prompt(record.prompt, { timeoutMs: record.timeoutMs })
      record.stopReason = result?.stopReason ?? null
      if (client.timeoutReason === 'idle') {
        outcome = 'timeout'
        record.error = `idle 超时（${config.idleTimeoutMs}ms 无 session/update）`
      } else if (client.timeoutReason === 'tool-stall') {
        outcome = 'timeout'
        record.error = `工具执行卡死（超过 ${client.toolStallTimeoutMs}ms 无结果）`
      } else if (client.timeoutReason === 'run') {
        outcome = 'timeout'
        record.error = `运行超时（${record.timeoutMs}ms）`
      } else if (result?.stopReason === 'cancelled' || record.cancelRequested) {
        outcome = 'cancelled'
      }
    } catch (failure) {
      if (record.cancelRequested) outcome = 'cancelled'
      else if (
        client.timeoutReason === 'idle' ||
        client.timeoutReason === 'tool-stall' ||
        client.timeoutReason === 'run'
      ) {
        outcome = 'timeout'
        record.error =
          client.timeoutReason === 'idle'
            ? `idle 超时（${config.idleTimeoutMs}ms 无 session/update）`
            : client.timeoutReason === 'tool-stall'
              ? `工具执行卡死（超过 ${client.toolStallTimeoutMs}ms 无结果）`
              : `运行超时（${record.timeoutMs}ms）`
      } else outcome = 'failed'
      if (!record.error) record.error = failure.message
    } finally {
      record.toolCalls = client.toolCalls
      record.updates = Math.max(record.updates, client.chunkUpdates)
      record.summary = client.assistantText ? client.assistantText.slice(-8000) : null
      await client.close().catch(() => {})
      record.client = null
    }

    if (outcome === 'succeeded' && record.allowedWriteGlobs.enforced) {
      const diff = await computeDeltaFiles(record.cwd, baseline)
      if (!diff.ok) {
        outcome = 'failed'
        record.error = `allowedWriteGlobs 校验失败：无法读取 git diff（${diff.error}）`
      } else {
        const ignoreRegexes = (record.allowedWriteGlobs.ignoredGlobs || []).map((g) => globToRegExp(g))
        const filteredFiles = diff.files.filter(
          (file) => !ignoreRegexes.some((regex) => regex.test(file)),
        )
        record.changedFiles = filteredFiles
        const violations = matchWriteGlobs(filteredFiles, record.allowedWriteGlobs.globs)
        record.allowedWriteGlobs.violations = violations
        if (violations.length) {
          outcome = 'failed'
          record.error = `allowedWriteGlobs 校验失败：写入白名单外文件 ${violations.join(', ')}`
        }
      }
    }

    record.status = record.cancelRequested && outcome !== 'failed' ? 'cancelled' : outcome
    record.finishedAt = new Date().toISOString()
    record.durationMs = Date.parse(record.finishedAt) - Date.parse(record.startedAt)
    await ctx.runs
      .finish(record.runId, { status: record.status, result: snapshot(record) })
      .catch((failure) => ctx.log.warn('回写 run 失败', { runId: record.runId, message: failure.message }))
    ctx.log.info('acp.dispatch 通用派发结束', {
      runId: record.runId,
      status: record.status,
      durationMs: record.durationMs,
    })
  }

  function get(params = {}) {
    const runId = text(params.runId) || text(params.id)
    if (!runId) {
      const error = new Error('acp.dispatch runs.get 缺少 runId')
      error.status = 400
      throw error
    }
    const record = records.get(runId)
    if (!record) {
      const error = new Error(`运行记录不存在: ${runId}`)
      error.status = 404
      throw error
    }
    return snapshot(record)
  }

  function cancel(params = {}) {
    const runId = text(params.runId) || text(params.id)
    if (!runId) {
      const error = new Error('acp.dispatch runs.cancel 缺少 runId')
      error.status = 400
      throw error
    }
    const record = records.get(runId)
    if (!record) {
      const error = new Error(`运行记录不存在: ${runId}`)
      error.status = 404
      throw error
    }
    if (!record.client) return { cancelled: false, status: record.status }
    record.cancelRequested = true
    record.client.cancel()
    return { cancelled: true, status: record.status }
  }

  function dispose() {
    for (const record of records.values()) {
      if (!record.client) continue
      try {
        record.cancelRequested = true
        record.client.cancel()
        record.client.close().catch(() => {})
      } catch {
        // 关闭失败不阻塞插件停止。
      }
    }
  }

  return { status, start, get, cancel, dispose, records }
}
