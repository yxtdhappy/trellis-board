import { createHash, randomUUID } from 'node:crypto'
import { ApiError } from './witops-client.js'
import { calendarDate, detailOf, numberOrNull, text } from './util.js'

const STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const FLOW_KEYS = Object.freeze({
  task: 'process_frvvi6zu',
  bug: 'process_sa4syvws',
})
const TYPE_CODES = Object.freeze({ task: 4, bug: 2 })
const TYPE_NAMES = Object.freeze({ task: '任务', bug: '缺陷' })
const FLOW_FALLBACK_NAMES = Object.freeze({
  process_frvvi6zu: '任务流程',
  process_sa4syvws: '缺陷流程',
})

const COMMON_FIELDS = new Set([
  'name',
  'title',
  'priorityDicConfigCode',
  'projectModuleId',
  'iterationId',
  'assignedToUserId',
  'assigneeUserId',
  'expectStartTime',
  'expectCompleteTime',
  'startTime',
  'endTime',
  'dateRange',
  'description',
  'expectHour',
  'industryDicConfigCode',
  'carbonCopyUsers',
  'annexReqList',
  'productLine',
  'testSelf',
])

const TASK_FIELDS = new Set([...COMMON_FIELDS, 'categoryDicConfigCode', 'parentId', 'isVerify'])

const BUG_FIELDS = new Set([
  ...COMMON_FIELDS,
  'categoryDicConfigCode',
  'envDicConfigCode',
  'projectList',
])

const CONTROL_KEYS = new Set([
  'kind',
  'requirementCode',
  'code',
  'fields',
  'confirm',
  'idempotencyKey',
  'payloadHash',
  'taskKey',
  'repositoryId',
  'retrySave',
  'retryFlowStart',
  'requestId',
])

const REQUIRED_BY_KIND = {
  task: [
    'name',
    'categoryDicConfigCode',
    'assignedToUserId',
    'expectStartTime',
    'expectCompleteTime',
  ],
  bug: [
    'name',
    'priorityDicConfigCode',
    'expectCompleteTime',
    'envDicConfigCode',
    'categoryDicConfigCode',
    'assignedToUserId',
    'description',
  ],
}

const FIELD_LABELS = {
  name: '标题',
  categoryDicConfigCode: '任务类别 / 缺陷原因',
  assignedToUserId: '处理人',
  priorityDicConfigCode: '优先级',
  expectStartTime: '开始日期',
  expectCompleteTime: '截止日期',
  envDicConfigCode: '所属环境',
  description: '描述',
  projectModuleId: '所属模块',
}

export class WorkitemApiError extends Error {
  constructor(code, message, { status = 400, retryable = false, detail = null } = {}) {
    super(message)
    this.name = 'WorkitemApiError'
    this.code = code
    this.status = status
    this.retryable = retryable
    this.detail = detail
  }
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasValue(value) {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.trim() !== ''
  if (Array.isArray(value)) return value.length > 0
  return true
}

function valueOf(source, ...paths) {
  for (const path of paths) {
    const parts = path.split('.')
    let current = source
    for (const part of parts) {
      if (current === null || current === undefined) break
      current = current[part]
    }
    if (hasValue(current)) return current
  }
  return null
}

function asId(value) {
  const raw = text(value)
  if (!raw) return null
  return /^\d+$/.test(raw) ? Number(raw) : raw
}

function asDate(value) {
  const raw = text(value)
  if (!raw) return null
  const date = calendarDate(raw)
  return date || null
}

function normalizeCode(value) {
  const raw = text(value).toUpperCase()
  const match = /^R(\d+)$/.exec(raw)
  return match ? `R${match[1]}` : ''
}

function rowsOf(payload) {
  if (Array.isArray(payload)) return payload
  return valueOf(payload, 'records', 'list', 'rows', 'data', 'items') || []
}

function strictRowsOf(payload) {
  const value = rowsOf(payload)
  return Array.isArray(value) ? value : []
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (!isObject(value)) return value
  const result = {}
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) result[key] = canonicalValue(value[key])
  }
  return result
}

function canonicalJson(value) {
  return JSON.stringify(canonicalValue(value))
}

function hashText(value) {
  return createHash('sha256').update(String(value)).digest('hex')
}

function hashValue(value) {
  return `sha256:${hashText(canonicalJson(value))}`
}

function today(now) {
  return calendarDate(now().toISOString())
}

function normalizeMode(detail) {
  const flag = numberOrNull(detail?.flag ?? detail?.storyCategory)
  const category = text(detail?.storyCategory ?? detail?.flag)
  const productId = valueOf(detail, 'productId', 'product.id', 'product.businessId')
  const projectId = valueOf(detail, 'projectId', 'project.id', 'project.businessId')
  const derivedFlag =
    flag === 1 || category === '项目'
      ? 1
      : flag === 2 || category === '产品' || category === '标品'
        ? 2
        : null
  if (derivedFlag === 1) {
    if (!hasValue(projectId)) {
      throw new WorkitemApiError('REQUIREMENT_MODE_UNKNOWN', '需求为项目模式，但详情缺少 projectId')
    }
    return { flag: 1, mode: 'project', productId: null, projectId }
  }
  if (derivedFlag === 2) {
    if (!hasValue(productId)) {
      throw new WorkitemApiError('REQUIREMENT_MODE_UNKNOWN', '需求为产品模式，但详情缺少 productId')
    }
    return { flag: 2, mode: 'product', productId, projectId: null }
  }
  if (hasValue(projectId) && !hasValue(productId)) {
    return { flag: 1, mode: 'project', productId: null, projectId }
  }
  if (hasValue(productId) && !hasValue(projectId)) {
    return { flag: 2, mode: 'product', productId, projectId: null }
  }
  if (hasValue(productId) && hasValue(projectId)) {
    throw new WorkitemApiError(
      'REQUIREMENT_MODE_UNKNOWN',
      '需求详情同时包含产品或项目标识，但没有可信的 flag，不能猜测模式',
    )
  }
  throw new WorkitemApiError('REQUIREMENT_MODE_UNKNOWN', '需求详情缺少产品或项目模式')
}

function normalizeRequirementCode(value) {
  const code = normalizeCode(value)
  if (!code) {
    throw new WorkitemApiError(
      'REQUIREMENT_CODE_INVALID',
      'requirementCode 必填且必须是 R 开头的需求号，例如 R35888',
    )
  }
  return code
}

function normalizeRequirement(detail, requestedCode, { itemLink } = {}) {
  const raw = Array.isArray(detail) ? detail[0] : detailOf(detail)
  if (!isObject(raw)) {
    throw new WorkitemApiError('REQUIREMENT_NOT_FOUND', `未找到需求 ${requestedCode}`, {
      status: 404,
    })
  }
  const code = normalizeCode(valueOf(raw, 'code', 'businessCode'))
  if (!code) {
    throw new WorkitemApiError(
      'REQUIREMENT_CODE_MISSING',
      '需求详情缺少平台需求号，无法确认关联对象',
      { status: 409 },
    )
  }
  if (code !== requestedCode) {
    throw new WorkitemApiError(
      'REQUIREMENT_CODE_MISMATCH',
      `平台返回的需求号 ${code} 与请求 ${requestedCode} 不一致`,
      { status: 409 },
    )
  }
  const storyIdValue = asId(valueOf(raw, 'businessId', 'sourceId', 'id'))
  if (!hasValue(storyIdValue)) {
    throw new WorkitemApiError(
      'REQUIREMENT_STORY_ID_MISSING',
      '需求详情缺少业务 ID，无法安全关联任务或 Bug',
    )
  }
  const storyId = String(storyIdValue)
  const mode = normalizeMode(raw)
  const moduleId = asId(
    valueOf(raw, 'projectModuleId', 'moduleId', 'projectModule.id', 'module.id'),
  )
  const priorityCode = text(valueOf(raw, 'priorityDicConfigCode', 'priorityCode'))
  const assigneeUserId = asId(
    valueOf(raw, 'assignedToUserId', 'assigneeUserId', 'assignedToUser.id'),
  )
  const assigneeName = text(
    valueOf(raw, 'assignedToUserName', 'assigneeName', 'assignedToUser.name'),
  )
  const iterationId = asId(valueOf(raw, 'iterationId', 'iteration.id'))
  const iterationName = text(valueOf(raw, 'iterationName', 'iteration.name'))
  const dates = {
    expectStartTime: asDate(valueOf(raw, 'expectStartTime', 'startTime', 'expectDesignComplete')),
    expectCompleteTime: asDate(
      valueOf(
        raw,
        'expectCompleteTime',
        'expectTestStart',
        'expectTestComplete',
        'expectOnline',
        'deadline',
      ),
    ),
    expectTestStart: asDate(valueOf(raw, 'expectTestStart')),
    expectTestComplete: asDate(valueOf(raw, 'expectTestComplete')),
    expectOnline: asDate(valueOf(raw, 'expectOnline')),
  }
  return {
    storyId,
    id: storyId,
    code,
    title: text(valueOf(raw, 'name', 'title')),
    status: text(valueOf(raw, 'sourceStatusName', 'statusName', 'status')),
    mode: mode.mode,
    flag: mode.flag,
    productId: mode.productId,
    projectId: mode.projectId,
    projectModuleId: moduleId,
    projectModuleName: text(
      valueOf(raw, 'projectModuleName', 'moduleName', 'projectModule.name', 'module.name'),
    ),
    iterationId,
    iterationName,
    priorityDicConfigCode: priorityCode,
    priorityName: text(valueOf(raw, 'priorityName', 'priority')),
    assignedToUserId: assigneeUserId,
    assigneeName,
    dates,
    description: text(valueOf(raw, 'description', 'content')),
    url: itemLink ? itemLink(3, storyId) : '',
  }
}

function normalizeFieldName(name) {
  const aliases = {
    title: 'name',
    assigneeUserId: 'assignedToUserId',
    startTime: 'expectStartTime',
    endTime: 'expectCompleteTime',
    moduleId: 'projectModuleId',
    categoryCode: 'categoryDicConfigCode',
    category: 'categoryDicConfigCode',
    env: 'envDicConfigCode',
  }
  return aliases[name] || name
}

function normalizeFields(input, kind) {
  const allowed = kind === 'task' ? TASK_FIELDS : BUG_FIELDS
  const nested = isObject(input.fields) ? input.fields : null
  const source = nested || input
  const fields = {}
  for (const [rawName, value] of Object.entries(source)) {
    if (!nested && CONTROL_KEYS.has(rawName)) continue
    if (nested && CONTROL_KEYS.has(rawName)) {
      throw new WorkitemApiError('INVALID_FIELDS', `fields 不允许包含控制字段 ${rawName}`)
    }
    const name = normalizeFieldName(rawName)
    if (!allowed.has(name)) {
      throw new WorkitemApiError('INVALID_FIELDS', `不支持的字段 ${rawName}`)
    }
    if (!hasValue(value)) continue
    if (name === 'dateRange') {
      if (!Array.isArray(value) || value.length < 2) {
        throw new WorkitemApiError('INVALID_FIELDS', 'dateRange 必须是 [开始日期, 结束日期]')
      }
      const start = asDate(value[0])
      const end = asDate(value[1])
      if (!start || !end) throw new WorkitemApiError('INVALID_FIELDS', 'dateRange 包含无效日期')
      fields.expectStartTime = start
      fields.expectCompleteTime = end
      continue
    }
    if (name === 'name' || name === 'description') {
      if (typeof value !== 'string') {
        throw new WorkitemApiError('INVALID_FIELDS', `${name} 必须是字符串`)
      }
      fields[name] = value.trim()
      continue
    }
    if (name === 'carbonCopyUsers' || name === 'annexReqList' || name === 'projectList') {
      if (!Array.isArray(value)) {
        throw new WorkitemApiError('INVALID_FIELDS', `${name} 必须是数组`)
      }
      fields[name] = name === 'carbonCopyUsers' ? value.map(asId) : value
      continue
    }
    if (name === 'testSelf' || name === 'isVerify') {
      fields[name] = value === true || value === 'true'
      continue
    }
    if (
      [
        'projectModuleId',
        'iterationId',
        'assignedToUserId',
        'parentId',
        'expectHour',
        'industryDicConfigCode',
      ].includes(name)
    ) {
      if (name === 'expectHour') {
        const numeric = Number(value)
        if (!Number.isFinite(numeric)) {
          throw new WorkitemApiError('INVALID_FIELDS', 'expectHour 必须是数字')
        }
        fields[name] = numeric
      } else {
        fields[name] = asId(value)
      }
      continue
    }
    if (name === 'expectStartTime' || name === 'expectCompleteTime') {
      const date = asDate(value)
      if (!date) throw new WorkitemApiError('INVALID_FIELDS', `${name} 必须是有效日期`)
      fields[name] = date
      continue
    }
    fields[name] = value
  }
  return fields
}

function setField(payload, sources, field, value, source) {
  if (!hasValue(value)) return
  payload[field] = value
  sources[field] = source
}

function buildPayload(requirement, kind, fields, now) {
  const payload = {
    flag: requirement.flag,
    projectId: requirement.projectId,
    productId: requirement.productId,
    storyId: asId(requirement.storyId),
  }
  const sources = {
    flag: 'requirement',
    projectId: 'requirement',
    productId: 'requirement',
    storyId: 'requirement',
  }
  if (requirement.projectModuleId !== null) {
    setField(payload, sources, 'projectModuleId', requirement.projectModuleId, 'requirement')
  }
  if (requirement.iterationId !== null) {
    setField(payload, sources, 'iterationId', requirement.iterationId, 'requirement')
  }
  if (requirement.priorityDicConfigCode) {
    setField(
      payload,
      sources,
      'priorityDicConfigCode',
      requirement.priorityDicConfigCode,
      'requirement',
    )
  }
  if (requirement.assignedToUserId !== null) {
    setField(payload, sources, 'assignedToUserId', requirement.assignedToUserId, 'requirement')
  }
  if (requirement.dates.expectStartTime) {
    setField(payload, sources, 'expectStartTime', requirement.dates.expectStartTime, 'requirement')
  }
  if (requirement.dates.expectCompleteTime) {
    setField(
      payload,
      sources,
      'expectCompleteTime',
      requirement.dates.expectCompleteTime,
      'requirement',
    )
  }
  if (kind === 'task' && requirement.description) {
    setField(payload, sources, 'description', requirement.description, 'requirement')
  }

  for (const [field, value] of Object.entries(fields)) {
    if (field === 'dateRange') continue
    setField(payload, sources, field, value, 'user')
  }

  if (!hasValue(payload.priorityDicConfigCode)) {
    payload.priorityDicConfigCode = '3'
    sources.priorityDicConfigCode = 'default'
  }
  if (kind === 'task') {
    payload.type = 5
    sources.type = 'default'
    if (!hasValue(payload.description)) {
      payload.description = ''
      sources.description = 'default'
    }
    if (!hasValue(payload.expectStartTime)) {
      payload.expectStartTime = today(now)
      sources.expectStartTime = 'default'
    }
    payload.expectHour = Number.isFinite(Number(fields.expectHour)) ? Number(fields.expectHour) : 0
    sources.expectHour = hasValue(fields.expectHour) ? 'user' : 'default'
    payload.carbonCopyUsers = Array.isArray(fields.carbonCopyUsers) ? fields.carbonCopyUsers : []
    payload.annexReqList = Array.isArray(fields.annexReqList) ? fields.annexReqList : []
    payload.isVerify = fields.isVerify === true
  } else {
    payload.sourceType = 1
    sources.sourceType = 'default'
    payload.expectHour = Number.isFinite(Number(fields.expectHour)) ? Number(fields.expectHour) : 0
    sources.expectHour = hasValue(fields.expectHour) ? 'user' : 'default'
    payload.carbonCopyUsers = Array.isArray(fields.carbonCopyUsers) ? fields.carbonCopyUsers : []
    payload.annexReqList = Array.isArray(fields.annexReqList) ? fields.annexReqList : []
    payload.projectList = Array.isArray(fields.projectList) ? fields.projectList : []
    payload.testSelf = fields.testSelf === true
    payload.productLine = fields.productLine ?? null
  }

  return { payload, sources }
}

function flattenConfigTree(rows, parentCode = null, level = 0, result = []) {
  for (const row of rows) {
    const code = text(valueOf(row, 'configCode', 'code', 'value'))
    const name = text(valueOf(row, 'configValue', 'name', 'label'))
    if (code) result.push({ code, name, parentCode, level })
    flattenConfigTree(
      rowsOf(valueOf(row, 'childs', 'children')),
      code || parentCode,
      level + 1,
      result,
    )
  }
  return result
}

function missingFields(kind, payload) {
  const missing = REQUIRED_BY_KIND[kind].filter((field) => !hasValue(payload[field]))
  if (!hasValue(payload.projectModuleId)) missing.push('projectModuleId')
  return [...new Set(missing)]
}

function publicRequirement(requirement) {
  return {
    storyId: requirement.storyId,
    code: requirement.code,
    requirementCode: requirement.code,
    title: requirement.title,
    status: requirement.status,
    mode: requirement.mode,
    flag: requirement.flag,
    productId: requirement.productId,
    projectId: requirement.projectId,
    projectModuleId: requirement.projectModuleId,
    projectModuleName: requirement.projectModuleName,
    iterationId: requirement.iterationId,
    iterationName: requirement.iterationName,
    priorityDicConfigCode: requirement.priorityDicConfigCode,
    priorityName: requirement.priorityName,
    assignedToUserId: requirement.assignedToUserId,
    assigneeName: requirement.assigneeName,
    dates: requirement.dates,
    url: requirement.url,
  }
}

function publicOperation(operation) {
  if (!operation) return null
  return {
    requestId: operation.requestId ?? null,
    idempotencyKey: operation.idempotencyKey,
    payloadHash: operation.payloadHash,
    kind: operation.kind,
    requirementCode: operation.requirementCode,
    stage: operation.stage,
    ok: operation.stage === 'completed',
    result: operation.result ?? null,
    link: operation.link ?? null,
    verification: operation.verification ?? null,
    verificationDetail: operation.verificationDetail ?? null,
    checks: operation.checks ?? null,
    error: operation.error ?? null,
    createdAt: operation.createdAt,
    updatedAt: operation.updatedAt,
    expiresAt: operation.expiresAt,
  }
}

function stageStatus(stage) {
  if (stage === 'completed') return 'succeeded'
  if (stage === 'failed') return 'failed'
  if (
    ['saveUnknown', 'flowStartUnknown', 'flowStartFailed', 'verifyPending', 'linkPending'].includes(
      stage,
    )
  ) {
    return 'pending'
  }
  return 'running'
}

function isExplicitUpstreamError(error) {
  return error instanceof ApiError && error.uncertain !== true
}

function isAuthenticationError(error) {
  return (
    error?.authExpired === true ||
    (error?.code === 1001 && /登录|token/i.test(String(error?.message || '')))
  )
}

function safeErrorDetail(detail) {
  if (!isObject(detail)) return detail ?? null
  const allowed = ['savedId', 'code', 'stage', 'verification', 'retryable', 'missing']
  const result = {}
  for (const key of allowed) {
    if (detail[key] !== undefined) result[key] = detail[key]
  }
  return result
}

function errorResponse(error, requestId, stage, kind) {
  const responseStage = text(error?.detail?.stage) || stage
  if (error instanceof WorkitemApiError) {
    return {
      status: error.status,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-request-id': requestId,
        'x-witops-stage': responseStage,
      },
      body: {
        ok: false,
        pending: error.status === 202,
        requestId,
        stage: responseStage,
        ...(kind ? { kind } : {}),
        code: error.code,
        error: error.message,
        retryable: error.retryable,
        ...(error.detail ? { detail: safeErrorDetail(error.detail) } : {}),
      },
    }
  }
  if (error?.code === 1001 || error?.authExpired) {
    const missing = /未登录|先登录|登录/.test(String(error.message || ''))
    return {
      status: 401,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-request-id': requestId,
        'x-witops-stage': responseStage,
      },
      body: {
        ok: false,
        pending: error.status === 202,
        requestId,
        stage: responseStage,
        ...(kind ? { kind } : {}),
        code: 'WITOPS_NOT_LOGGED_IN',
        error: missing
          ? '尚未登录 WitOps，请先在 Board 的 WitOps 面板登录，然后重试'
          : 'WitOps 登录状态已失效，请重新登录',
        retryable: true,
      },
    }
  }
  if (error?.code === -32602) {
    return {
      status: 400,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-request-id': requestId,
        'x-witops-stage': responseStage,
      },
      body: {
        ok: false,
        pending: error.status === 202,
        requestId,
        stage: responseStage,
        ...(kind ? { kind } : {}),
        code: 'INVALID_INPUT',
        error: String(error.message || '请求参数无效'),
        retryable: false,
      },
    }
  }
  return {
    status: 502,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-request-id': requestId,
      'x-witops-stage': responseStage,
    },
    body: {
      ok: false,
      pending: false,
      requestId,
      stage: responseStage,
      ...(kind ? { kind } : {}),
      code: 'WITOPS_UPSTREAM_ERROR',
      error: String(error?.message || 'WitOps 请求失败').slice(0, 240),
      retryable: true,
    },
  }
}

function successfulResult(status, body, requestId, stage, kind) {
  const pending = status === 202
  return {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-request-id': requestId,
      'x-witops-stage': stage,
    },
    body: {
      ok: !pending,
      pending,
      requestId,
      stage,
      ...(kind ? { kind } : {}),
      ...body,
    },
  }
}

export function createAgentWorkitemApi({
  ctx,
  config,
  client,
  session,
  itemLink,
  now = () => new Date(),
  requestIdFactory = randomUUID,
} = {}) {
  const locks = new Map()

  function header(request, name) {
    const value = request?.headers?.[name] ?? request?.headers?.[name.toLowerCase()]
    return text(Array.isArray(value) ? value[0] : value)
  }

  function requestIdOf(request) {
    const supplied = header(request, 'x-request-id')
    if (/^[a-zA-Z0-9._:-]{8,128}$/.test(supplied)) return supplied
    return requestIdFactory()
  }

  function idempotencyPrefix(value) {
    return hasValue(value) ? String(value).slice(0, 16) : null
  }

  function logStage({ requestId, request, kind, stage, result, status, error, startedAt }) {
    const fields = {
      requestId,
      method: request?.method || null,
      endpoint: request?.path || null,
      kind: kind || null,
      stage,
      result,
      httpStatus: status ?? null,
      upstreamCode: error?.code ?? null,
      durationMs: Math.max(0, Date.now() - startedAt),
      idempotencyKeyPrefix: idempotencyPrefix(request?.agentIdempotencyKey),
    }
    ctx.log.info('witops agent api', fields)
  }

  async function runRoute(request, stage, handler, { kind = null } = {}) {
    const requestId = requestIdOf(request)
    const startedAt = Date.now()
    const routeKind = kind || request?.agentKind || null
    try {
      const result = await handler(requestId)
      const status = Number.isInteger(result?.status) ? result.status : 200
      const stageName = result?.body?.stage || stage
      const outcome =
        result?.body?.ok === false
          ? 'failed'
          : /Unknown|Pending/i.test(stageName)
            ? 'pending'
            : status >= 200 && status < 300
              ? 'success'
              : 'failed'
      logStage({
        requestId,
        request,
        kind: result?.body?.kind || routeKind,
        stage: stageName,
        result: outcome,
        status,
        startedAt,
      })
      return result
    } catch (error) {
      const response = errorResponse(error, requestId, stage, routeKind)
      logStage({
        requestId,
        request,
        kind: routeKind,
        stage: response.body.stage || stage,
        result: 'failed',
        status: response.status,
        error,
        startedAt,
      })
      return response
    }
  }

  async function withLock(key, handler) {
    const previous = locks.get(key) || Promise.resolve()
    const current = previous.catch(() => {}).then(handler)
    locks.set(key, current)
    try {
      return await current
    } finally {
      if (locks.get(key) === current) locks.delete(key)
    }
  }

  async function ensureUserId() {
    const userId = await session.resolveUserId()
    if (!hasValue(userId)) {
      throw new WorkitemApiError('WITOPS_USER_UNKNOWN', '无法确定当前 WitOps 用户', {
        status: 401,
        retryable: true,
      })
    }
    return String(userId)
  }

  async function readRequirement(requestedCode) {
    const code = normalizeRequirementCode(requestedCode)
    const detail = await session.authorized((token) => client.storyByCode(code, { token }))
    return normalizeRequirement(detail, code, { itemLink })
  }

  async function loadFlow(kind, requestId) {
    const expected = FLOW_KEYS[kind]
    if (!expected) throw new WorkitemApiError('INVALID_KIND', '只支持 task 或 bug')
    const data = await session.authorized((token) => client.flowDefinitions({}, { token }))
    const definitions = strictRowsOf(data)
    const flow = definitions.find((item) => {
      return (
        text(valueOf(item, 'key', 'processDefinitionKey')) === expected &&
        hasValue(valueOf(item, 'id', 'processDefinitionId'))
      )
    })
    if (!flow) {
      throw new WorkitemApiError(
        'FLOW_DEFINITION_UNAVAILABLE',
        `未找到 ${FLOW_FALLBACK_NAMES[expected] || expected}，无法安全启动流程`,
        { status: 502, retryable: true, detail: { requestId } },
      )
    }
    return {
      key: expected,
      definitionId: text(valueOf(flow, 'id', 'processDefinitionId')),
      name: text(valueOf(flow, 'name', 'processName')) || FLOW_FALLBACK_NAMES[expected] || expected,
    }
  }

  async function previewData(input) {
    const kind = text(input.kind).toLowerCase()
    if (kind !== 'task' && kind !== 'bug') {
      throw new WorkitemApiError('INVALID_KIND', 'kind 只能是 task 或 bug')
    }
    const requirement = await readRequirement(input.requirementCode)
    const fields = normalizeFields(input, kind)
    const { payload, sources } = buildPayload(requirement, kind, fields, now)
    const missing = missingFields(kind, payload)
    const process = await loadFlow(kind)
    const payloadHash = hashValue(payload)
    const idempotencyKey = `sha256:${hashText(`${kind}\n${requirement.storyId}\n${payloadHash}`).slice(0, 40)}`
    return {
      kind,
      requirement,
      fields,
      payload,
      fieldSources: sources,
      missing,
      warnings: [],
      idempotencyKey,
      payloadHash,
      process,
    }
  }

  async function readOperation(userId, idempotencyKey) {
    if (!hasValue(idempotencyKey)) {
      throw new WorkitemApiError('IDEMPOTENCY_KEY_REQUIRED', '缺少 idempotencyKey')
    }
    const key = `agentCreate:${userId}:${idempotencyKey}`
    const operation = await ctx.store.get(key)
    if (!operation) return null
    if (Date.parse(operation.expiresAt) <= Date.now()) {
      await ctx.store.delete(key)
      return null
    }
    return operation
  }

  async function writeOperation(userId, operation) {
    const at = now().toISOString()
    const next = {
      ...operation,
      updatedAt: at,
      expiresAt: new Date(Date.now() + STATE_TTL_MS).toISOString(),
    }
    await ctx.store.set(`agentCreate:${userId}:${next.idempotencyKey}`, next)
    return next
  }

  async function transition(userId, operation, stage, extra = {}) {
    const next = {
      ...operation,
      ...extra,
      stage,
      status: stageStatus(stage),
    }
    return writeOperation(userId, next)
  }

  function operationClient(operation) {
    return {
      kind: operation.kind,
      stage: operation.stage,
      result: operation.result ?? null,
      link: operation.link ?? null,
      error: operation.error ?? null,
      idempotencyKey: operation.idempotencyKey,
      payloadHash: operation.payloadHash,
    }
  }

  async function verifyOperation(operation, requirement, payload, token) {
    const result = operation.result || {}
    const verifyId =
      result.savedBusinessId ||
      (result.code && /^[RTB]?(\d+)$/i.exec(String(result.code))?.[1]) ||
      result.savedId
    if (!hasValue(verifyId)) {
      return {
        stage: 'verifyPending',
        verification: 'saved response has no business id or code',
        detail: null,
      }
    }
    let detail
    try {
      detail = await session.authorized((currentToken) =>
        client.nodeTaskDetail(
          { id: asId(verifyId), type: TYPE_CODES[operation.kind] },
          { token: currentToken || token },
        ),
      )
    } catch (error) {
      if (isAuthenticationError(error)) {
        return {
          stage: 'verifyPending',
          verification: 'WITOPS_NOT_LOGGED_IN',
          detail: null,
          authExpired: true,
        }
      }
      return {
        stage: 'verifyPending',
        verification: 'nodeTask/detail failed',
        detail: null,
        error,
      }
    }
    const raw = Array.isArray(detail) ? detail[0] : detail
    if (!isObject(raw)) {
      return {
        stage: 'verifyPending',
        verification: 'nodeTask/detail returned no record',
        detail: null,
      }
    }
    const code = text(valueOf(raw, 'code', 'businessCode')) || result.code || null
    const storyId = asId(valueOf(raw, 'storyId', 'parentId', 'parentStoryId'))
    const fieldPaths = {
      name: ['name', 'title'],
      projectModuleId: ['projectModuleId', 'projectModule.id', 'moduleId', 'module.id'],
      priorityDicConfigCode: ['priorityDicConfigCode', 'priority.code'],
      iterationId: ['iterationId', 'iteration.id'],
      assignedToUserId: ['assignedToUserId', 'assigneeUserId', 'assignedToUser.id'],
      expectStartTime: ['expectStartTime', 'startTime'],
      expectCompleteTime: ['expectCompleteTime', 'endTime', 'deadline'],
      categoryDicConfigCode: ['categoryDicConfigCode', 'categoryCode'],
      ...(operation.kind === 'bug'
        ? { envDicConfigCode: ['envDicConfigCode', 'envDicConfig.code'] }
        : {}),
    }
    const fields = {}
    for (const [field, paths] of Object.entries(fieldPaths)) {
      const expected = payload[field]
      if (!hasValue(expected)) continue
      const actual = valueOf(raw, ...paths)
      fields[field] =
        hasValue(actual) &&
        (field.endsWith('Time')
          ? asDate(actual) === asDate(expected)
          : String(actual) === String(expected))
    }
    const checks = {
      code: Boolean(code) && new RegExp(`^${operation.kind === 'bug' ? 'B' : 'T'}\\d+$`).test(code),
      story: String(storyId ?? '') === String(requirement.storyId),
      fields,
    }
    if (!checks.code || !checks.story || !Object.values(fields).every(Boolean)) {
      return {
        stage: 'verifyPending',
        verification: 'nodeTask/detail returned mismatched code, story linkage, or fields',
        detail: raw,
        checks,
      }
    }
    return {
      stage: 'flowStarted',
      verification: 'nodeTask/detail',
      detail: raw,
      checks,
    }
  }

  function resultFromSaved(operation, detail) {
    const saved = operation.result || {}
    const raw = isObject(detail) ? detail : {}
    return {
      savedId: saved.savedId ?? saved.id ?? null,
      savedBusinessId: saved.savedBusinessId ?? valueOf(raw, 'businessId') ?? null,
      id: saved.savedId ?? saved.id ?? null,
      businessId: saved.savedBusinessId ?? valueOf(raw, 'businessId') ?? null,
      code: valueOf(raw, 'code', 'businessCode') || saved.code || null,
      name: valueOf(raw, 'name', 'title') || saved.name || null,
      typeName: valueOf(raw, 'typeName') || TYPE_NAMES[operation.kind],
      sourceStatusName: valueOf(raw, 'sourceStatusName', 'statusName', 'status') || null,
      assignedToUserName: valueOf(raw, 'assignedToUserName', 'assigneeName') || null,
      priorityDicConfigCode:
        valueOf(raw, 'priorityDicConfigCode') ?? saved.priorityDicConfigCode ?? null,
      categoryDicConfigCode:
        valueOf(raw, 'categoryDicConfigCode') ?? saved.categoryDicConfigCode ?? null,
      expectStartTime: valueOf(raw, 'expectStartTime') ?? saved.expectStartTime ?? null,
      expectCompleteTime: valueOf(raw, 'expectCompleteTime') ?? saved.expectCompleteTime ?? null,
      storyId: valueOf(raw, 'storyId', 'parentId', 'parentStoryId') ?? saved.storyId ?? null,
      productId: valueOf(raw, 'productId') ?? saved.productId ?? null,
      projectId: valueOf(raw, 'projectId') ?? saved.projectId ?? null,
      projectModuleId: valueOf(raw, 'projectModuleId') ?? saved.projectModuleId ?? null,
      envDicConfigCode: valueOf(raw, 'envDicConfigCode') ?? saved.envDicConfigCode ?? null,
    }
  }

  async function linkOperation(userId, operation, taskKey) {
    if (operation.stage === 'completed' && operation.link?.syncStatus === 'linked') {
      return operation
    }
    if (!['completed', 'linkPending'].includes(operation.stage)) {
      throw new WorkitemApiError('LINK_NOT_READY', '详情核验完成前不能写回 Trellis 关联', {
        status: 409,
        retryable: true,
        detail: { stage: operation.stage },
      })
    }
    const result = operation.result || {}
    if (!hasValue(result.savedId) && !hasValue(result.code)) {
      throw new WorkitemApiError('LINK_NOT_READY', '平台记录尚未创建成功，不能写回 Trellis 关联', {
        status: 409,
        retryable: true,
      })
    }
    const requestedTaskKey = text(taskKey)
    const storedTaskKey = text(operation.taskKey)
    if (requestedTaskKey && storedTaskKey && requestedTaskKey !== storedTaskKey) {
      throw new WorkitemApiError(
        'TRELLIS_TASK_MISMATCH',
        '重试关联必须使用创建时指定的 Trellis 任务',
        { status: 409, detail: { stage: operation.stage } },
      )
    }
    const targetTaskKey = requestedTaskKey || storedTaskKey
    if (!targetTaskKey) {
      return transition(userId, operation, 'completed', {
        link: {
          syncStatus: 'not-requested',
          message: '未提供 taskKey，平台记录已创建但未写回 Trellis',
        },
      })
    }
    if (typeof ctx.tasks?.updateMeta !== 'function') {
      return transition(userId, operation, 'linkPending', {
        taskKey: targetTaskKey,
        link: {
          syncStatus: 'linkPending',
          message: '当前插件宿主未提供 ctx.tasks.updateMeta',
        },
      })
    }
    const type = TYPE_CODES[operation.kind]
    const businessId =
      result.savedBusinessId ||
      result.businessId ||
      result.savedId ||
      /^[RTB]?(\d+)$/i.exec(String(result.code || ''))?.[1]
    const meta = {
      type,
      typeName: TYPE_NAMES[operation.kind],
      businessId: String(businessId),
      code: result.code || String(businessId),
      url: itemLink ? itemLink(type, businessId) : '',
      source: 'agent-api',
      storyId: String(operation.requirement?.storyId ?? ''),
      storyCode: operation.requirement?.code ?? null,
      idempotencyKey: operation.idempotencyKey,
      requestId: operation.requestId ?? null,
      syncStatus: 'linked',
      linkedAt: now().toISOString(),
    }
    try {
      const updated = await ctx.tasks.updateMeta({
        taskKey: targetTaskKey,
        meta: { witops: meta },
      })
      return transition(userId, operation, 'completed', {
        taskKey: targetTaskKey,
        link: {
          syncStatus: 'linked',
          taskKey: updated.taskKey || targetTaskKey,
          meta: updated.meta?.witops ?? meta,
        },
      })
    } catch (error) {
      const pending = await transition(userId, operation, 'linkPending', {
        taskKey: targetTaskKey,
        link: {
          syncStatus: 'linkPending',
          message: String(error?.message || 'Trellis 关联写回失败').slice(0, 200),
        },
      })
      if (error?.code === 1004 || /冲突/.test(String(error.message || ''))) {
        throw new WorkitemApiError(
          'TRELLIS_META_CONFLICT',
          'Trellis task.json.meta.witops 已有关联，拒绝覆盖',
          { status: 409, retryable: false, detail: { stage: pending.stage } },
        )
      }
      return pending
    }
  }

  async function performCreate(input, requestId) {
    const kind = text(input.kind).toLowerCase()
    if (kind !== 'task' && kind !== 'bug') {
      throw new WorkitemApiError('INVALID_KIND', 'kind 只能是 task 或 bug')
    }
    if (input.confirm !== true) {
      throw new WorkitemApiError(
        'CONFIRMATION_REQUIRED',
        '正式创建必须由用户确认后传入 confirm=true',
      )
    }
    const key = text(input.idempotencyKey)
    if (!key) throw new WorkitemApiError('IDEMPOTENCY_KEY_REQUIRED', '缺少 idempotencyKey')
    const payloadHash = text(input.payloadHash)
    if (!payloadHash) throw new WorkitemApiError('PAYLOAD_HASH_REQUIRED', '缺少 payloadHash')
    if (!hasValue(input.requirementCode)) {
      throw new WorkitemApiError('REQUIREMENT_CODE_REQUIRED', 'requirementCode 必填')
    }

    const userId = await ensureUserId()
    const existing = await readOperation(userId, key)
    if (existing?.payloadHash && existing.payloadHash !== payloadHash) {
      throw new WorkitemApiError(
        'IDEMPOTENCY_CONFLICT',
        '同一 idempotencyKey 不能提交不同的 payload，请重新预检',
        { status: 409 },
      )
    }
    const requestedTaskKey = text(input.taskKey)
    if (
      requestedTaskKey &&
      text(existing?.taskKey) &&
      requestedTaskKey !== text(existing.taskKey)
    ) {
      throw new WorkitemApiError(
        'TRELLIS_TASK_MISMATCH',
        '同一 idempotencyKey 不能改用另一个 Trellis 任务',
        { status: 409, detail: { stage: existing.stage } },
      )
    }
    if (existing?.stage === 'completed') {
      return {
        status: 200,
        body: {
          operation: publicOperation(existing),
          resumed: true,
          verification: existing.verification || 'operation-store',
        },
      }
    }
    if (existing?.stage === 'saveUnknown' || existing?.stage === 'saving') {
      if (input.retrySave !== true) {
        throw new WorkitemApiError(
          'SAVE_UNKNOWN',
          '上一次保存请求结果未知，不能直接重试；请先核验平台中不存在该记录',
          { status: 409, retryable: true, detail: { stage: 'saveUnknown' } },
        )
      }
    }
    if (
      (existing?.stage === 'flowStartUnknown' || existing?.stage === 'flowStarting') &&
      input.retryFlowStart !== true
    ) {
      throw new WorkitemApiError(
        'FLOW_START_UNKNOWN',
        '上一次流程启动结果未知，不能直接重试；请先核验该记录尚未启动流程',
        { status: 409, retryable: true, detail: { stage: 'flowStartUnknown' } },
      )
    }

    const preview = await previewData(input)
    if (preview.missing.length) {
      throw new WorkitemApiError(
        'REQUIRED_FIELDS_MISSING',
        `创建前仍有必填字段缺失: ${preview.missing.join(', ')}`,
        { status: 400, detail: { stage: 'preview', missing: preview.missing } },
      )
    }
    if (preview.idempotencyKey !== key || preview.payloadHash !== payloadHash) {
      throw new WorkitemApiError(
        'PAYLOAD_CHANGED',
        '当前需求字段生成的 payloadHash 与预检不一致，请重新预检',
        { status: 409, detail: { stage: 'preflight' } },
      )
    }
    const operationKey = `${userId}\n${key}`
    return withLock(operationKey, async () => {
      let operation = await readOperation(userId, key)
      if (!operation) {
        operation = {
          kind,
          requirementCode: preview.requirement.code,
          requirement: preview.requirement,
          payloadHash,
          idempotencyKey: key,
          process: preview.process,
          taskKey: text(input.taskKey) || null,
          requestId,
          stage: 'prepared',
          status: 'running',
          result: null,
          link: null,
          error: null,
          createdAt: now().toISOString(),
        }
        operation = await writeOperation(userId, operation)
      } else if (operation.payloadHash !== payloadHash) {
        throw new WorkitemApiError(
          'IDEMPOTENCY_CONFLICT',
          '同一 idempotencyKey 不能提交不同的 payload，请重新预检',
          { status: 409 },
        )
      } else if (operation.stage === 'completed') {
        return {
          status: 200,
          body: {
            operation: publicOperation(operation),
            resumed: true,
            verification: operation.verification || 'operation-store',
          },
        }
      }

      const token = await session.ensureToken()
      if (!operation.result?.savedId) {
        operation = await transition(userId, operation, 'saving', { payload: preview.payload })
        let saved
        try {
          saved =
            kind === 'task'
              ? await client.taskSave(preview.payload, { token })
              : await client.bugSave(preview.payload, { token })
        } catch (error) {
          if (error?.authExpired) {
            operation = await transition(userId, operation, 'failed', {
              error: {
                stage: 'save',
                code: error.code ?? null,
                message: String(error.message || '保存鉴权失败').slice(0, 200),
              },
            })
            throw new WorkitemApiError(
              'WITOPS_NOT_LOGGED_IN',
              'WitOps 登录状态已失效，请重新登录',
              { status: 401, retryable: true },
            )
          }
          if (isExplicitUpstreamError(error)) {
            operation = await transition(userId, operation, 'failed', {
              error: {
                stage: 'save',
                code: error.code ?? error.status ?? null,
                message: String(error.message || '保存失败').slice(0, 200),
              },
            })
            throw new WorkitemApiError('SAVE_FAILED', 'WitOps 保存失败，请修正输入后重新预检', {
              status: 502,
              detail: { stage: 'save' },
            })
          }
          operation = await transition(userId, operation, 'saveUnknown', {
            error: {
              stage: 'saveUnknown',
              message: '保存请求结果未知，禁止直接重复创建',
            },
          })
          throw new WorkitemApiError(
            'SAVE_UNKNOWN',
            '保存请求结果未知，已停止后续流程；请先核验平台记录',
            { status: 502, retryable: true, detail: { stage: 'saveUnknown' } },
          )
        }
        const rawSaved = Array.isArray(saved) ? saved[0] : saved
        const savedId = valueOf(rawSaved, 'id', 'businessId')
        if (!hasValue(savedId)) {
          operation = await transition(userId, operation, 'saveUnknown', {
            result: { savedId: null, saved: rawSaved ?? null },
            error: { stage: 'saveUnknown', message: '保存响应缺少 id' },
          })
          throw new WorkitemApiError('SAVE_UNKNOWN', '保存响应缺少记录 ID，已停止流程启动', {
            status: 502,
            retryable: true,
            detail: { stage: 'saveUnknown' },
          })
        }
        operation = await transition(userId, operation, 'saved', {
          result: {
            savedId,
            savedBusinessId: valueOf(rawSaved, 'businessId') ?? null,
            code: valueOf(rawSaved, 'code', 'businessCode') ?? null,
            saved: rawSaved,
          },
        })
      }

      if (!['flowStarted', 'completed', 'verifyPending', 'linkPending'].includes(operation.stage)) {
        operation = await transition(userId, operation, 'flowStarting')
        let flowResult
        try {
          flowResult = await client.startFlow(
            {
              processDefinitionKey: operation.process.key,
              processDefinitionId: operation.process.definitionId,
              variables: preview.payload,
              businessKey: operation.result.savedId,
            },
            { token },
          )
        } catch (error) {
          if (isAuthenticationError(error)) {
            operation = await transition(userId, operation, 'flowStartFailed', {
              error: {
                stage: 'flowStartFailed',
                code: 'WITOPS_NOT_LOGGED_IN',
                message: '流程启动前 WitOps 登录状态已失效',
              },
            })
            throw new WorkitemApiError(
              'WITOPS_NOT_LOGGED_IN',
              'WitOps 登录状态已失效，请重新登录后重试流程',
              {
                status: 401,
                retryable: true,
                detail: {
                  savedId: String(operation.result.savedId),
                  stage: 'flowStartFailed',
                },
              },
            )
          }
          if (isExplicitUpstreamError(error)) {
            operation = await transition(userId, operation, 'flowStartFailed', {
              error: {
                stage: 'flowStartFailed',
                code: error.code ?? error.status ?? null,
                message: String(error.message || '流程启动失败').slice(0, 200),
              },
            })
            throw new WorkitemApiError(
              'FLOW_START_FAILED',
              '平台记录已保存，但流程启动失败；可使用同一 idempotencyKey 重试流程',
              {
                status: 502,
                retryable: true,
                detail: { savedId: String(operation.result.savedId), stage: 'flowStartFailed' },
              },
            )
          }
          operation = await transition(userId, operation, 'flowStartUnknown', {
            error: {
              stage: 'flowStartUnknown',
              message: '流程启动请求结果未知，禁止直接重试',
            },
          })
          throw new WorkitemApiError(
            'FLOW_START_UNKNOWN',
            '平台记录已保存，但流程启动结果未知；请先核验流程状态',
            {
              status: 502,
              retryable: true,
              detail: { savedId: String(operation.result.savedId), stage: 'flowStartUnknown' },
            },
          )
        }
        operation = await transition(userId, operation, 'flowStarted', {
          flow: { ok: true, response: flowResult ?? null },
        })
      }

      let verification
      try {
        verification = await verifyOperation(operation, preview.requirement, preview.payload, token)
      } catch (error) {
        verification = {
          stage: 'verifyPending',
          verification: 'verification exception',
          error,
        }
      }
      if (verification.stage !== 'flowStarted') {
        operation = await transition(userId, operation, 'verifyPending', {
          verification: verification.verification,
          verificationDetail: verification.detail
            ? {
                code: valueOf(verification.detail, 'code', 'businessCode'),
                storyId: valueOf(verification.detail, 'storyId', 'parentId', 'parentStoryId'),
              }
            : null,
          checks: verification.checks ?? null,
          error: {
            stage: 'verifyPending',
            message: verification.verification,
          },
        })
        if (verification.authExpired) {
          throw new WorkitemApiError(
            'WITOPS_NOT_LOGGED_IN',
            'WitOps 登录状态已失效，请重新登录后继续核验',
            {
              status: 401,
              retryable: true,
              detail: {
                savedId: String(operation.result?.savedId || ''),
                stage: 'verifyPending',
              },
            },
          )
        }
        throw new WorkitemApiError(
          'VERIFY_PENDING',
          '平台记录已创建，但详情核验尚未完成；可稍后用 operation 查询或重试创建',
          {
            status: 202,
            retryable: true,
            detail: { stage: 'verifyPending', code: operation.result?.code || null },
          },
        )
      }
      operation = await transition(userId, operation, 'completed', {
        verification: verification.verification,
        result: resultFromSaved(operation, verification.detail),
      })
      operation = await linkOperation(userId, operation, input.taskKey)
      const status = operation.stage === 'linkPending' ? 202 : 200
      return {
        status,
        body: {
          operation: publicOperation(operation),
          result: operation.result,
          verification: operation.verification || 'nodeTask/detail',
          linkPending: operation.stage === 'linkPending',
        },
      }
    })
  }

  async function statusRoute(request) {
    return runRoute(request, 'status', async (requestId) => {
      let auth = session.status()
      const hasStoredPassword = await session.hasStoredPassword()
      const hasStoredSession = await session.hasStoredSession()
      const hasConfiguredCredential =
        Boolean(config.credentials?.password) || Boolean(config.credentials?.token)
      if (!auth.hasToken && (hasConfiguredCredential || hasStoredPassword || hasStoredSession)) {
        try {
          await session.ensureToken()
          auth = session.status()
        } catch (error) {
          auth = {
            ...session.status(),
            deferredError: String(error?.message || '登录检查失败').slice(0, 200),
          }
        }
      }
      const ready = auth.status === 'authenticated'
      return successfulResult(
        200,
        {
          configured: Boolean(config.baseUrl),
          plugin: {
            id: ctx.plugin.id,
            version: ctx.plugin.version,
            enabled: true,
          },
          ready,
          authenticated: ready,
          auth: {
            ...auth,
            hasStoredPassword,
            hasStoredSession,
          },
          hint: ready ? null : '请先在 Board 的 WitOps 面板登录，然后重试',
          capabilities: {
            task: true,
            bug: true,
            requirementCreate: false,
          },
        },
        requestId,
        'status',
      )
    })
  }

  async function requirementRoute(request) {
    return runRoute(request, 'requirement', async (requestId) => {
      const requirement = await readRequirement(
        request.query?.code ?? request.query?.requirementCode,
      )
      return successfulResult(
        200,
        {
          requirement: publicRequirement(requirement),
          ...publicRequirement(requirement),
        },
        requestId,
        'requirement',
      )
    })
  }

  async function catalogProjectsRoute(request) {
    return runRoute(request, 'catalog', async (requestId) => {
      const kind = text(request.query?.kind).toLowerCase()
      if (kind && kind !== 'product' && kind !== 'project') {
        throw new WorkitemApiError('INVALID_KIND', 'kind 只能是 product 或 project')
      }
      const types = kind ? [kind === 'product' ? 0 : 2] : [0, 2]
      const projects = []
      for (const type of types) {
        const data = await session.authorized((token) =>
          client.projects({ type, size: 10000 }, { token }),
        )
        for (const row of strictRowsOf(data)) {
          projects.push({
            id: asId(valueOf(row, 'id', 'projectId', 'businessId')),
            name: text(valueOf(row, 'name', 'projectName', 'title')),
            code: text(valueOf(row, 'code', 'projectCode')),
            kind: type === 0 ? 'product' : 'project',
          })
        }
      }
      return successfulResult(
        200,
        { items: projects.filter((item) => item.id && item.name) },
        requestId,
        'catalog.projects',
      )
    })
  }

  async function catalogModulesRoute(request) {
    return runRoute(request, 'catalog', async (requestId) => {
      const params = {}
      if (hasValue(request.query?.productId)) params.productId = asId(request.query.productId)
      if (hasValue(request.query?.projectId)) params.projectId = asId(request.query.projectId)
      if (!params.productId && !params.projectId) {
        throw new WorkitemApiError('INVALID_INPUT', 'modules 查询需要 productId 或 projectId')
      }
      const data = await session.authorized((token) => client.projectModules(params, { token }))
      const rows = []
      const walk = (items, parentId = null, level = 0) => {
        if (!Array.isArray(items)) return
        for (const item of items) {
          const id = asId(valueOf(item, 'id', 'moduleId', 'projectModuleId'))
          if (id) {
            rows.push({
              id,
              name: text(valueOf(item, 'name', 'moduleName', 'projectModuleName')),
              code: text(valueOf(item, 'code', 'moduleCode')),
              parentId,
              level,
            })
          }
          walk(valueOf(item, 'children'), id || parentId, level + 1)
        }
      }
      walk(Array.isArray(data) ? data : rowsOf(data))
      return successfulResult(200, { items: rows }, requestId, 'catalog.modules')
    })
  }

  async function catalogUsersRoute(request) {
    return runRoute(request, 'catalog', async (requestId) => {
      const size = Math.min(500, Math.max(1, Number(request.query?.size) || 100))
      const query = text(request.query?.query || request.query?.q || request.query?.name)
      const body = { current: 1, size, status: 1 }
      if (query) body.username = query
      const data = await session.authorized((token) => client.userPage(body, { token }))
      const items = strictRowsOf(data)
        .map((row) => ({
          id: asId(valueOf(row, 'id', 'userId')),
          name: text(valueOf(row, 'username', 'nickname', 'name', 'displayName')),
          account: text(valueOf(row, 'username', 'account')),
        }))
        .filter((item) => item.id && item.name)
      return successfulResult(200, { items }, requestId, 'catalog.users')
    })
  }

  async function catalogDictionariesRoute(request) {
    return runRoute(request, 'catalog', async (requestId) => {
      const kind = text(request.query?.kind).toLowerCase()
      if (kind && kind !== 'task' && kind !== 'bug') {
        throw new WorkitemApiError('INVALID_KIND', 'kind 只能是 task 或 bug')
      }
      const types =
        kind === 'task'
          ? ['taskCategory', 'priority']
          : kind === 'bug'
            ? ['systemEnv', 'priority']
            : ['taskCategory', 'systemEnv', 'priority']
      const dictionaries = {}
      for (const type of types) {
        const data = await session.authorized((token) =>
          client.dictionary({ type, status: 1, size: 1000 }, { token }),
        )
        dictionaries[type] = strictRowsOf(data).map((row) => ({
          code: text(valueOf(row, 'code', 'value')),
          name: text(valueOf(row, 'name', 'label')),
        }))
      }
      if (kind !== 'task') {
        const data = await session.authorized((token) =>
          client.systemConfig({ configType: 0, current: 1, size: 1000, enabled: true }, { token }),
        )
        dictionaries.bugReason = flattenConfigTree(strictRowsOf(data))
      }
      return successfulResult(200, { dictionaries }, requestId, 'catalog.dictionaries')
    })
  }

  async function catalogFlowsRoute(request) {
    return runRoute(request, 'catalog', async (requestId) => {
      const kind = text(request.query?.kind).toLowerCase()
      if (kind && kind !== 'task' && kind !== 'bug') {
        throw new WorkitemApiError('INVALID_KIND', 'kind 只能是 task 或 bug')
      }
      const data = await session.authorized((token) => client.flowDefinitions({}, { token }))
      const wanted = kind ? FLOW_KEYS[kind] : null
      const items = strictRowsOf(data)
        .map((item) => ({
          key: text(valueOf(item, 'key', 'processDefinitionKey')),
          id: text(valueOf(item, 'id', 'processDefinitionId')),
          name: text(valueOf(item, 'name', 'processName')),
        }))
        .filter((item) => item.key && item.id)
        .filter((item) => !wanted || item.key === wanted)
      return successfulResult(200, { items }, requestId, 'catalog.flows')
    })
  }

  async function previewRoute(request) {
    return runRoute(request, 'preview', async (requestId) => {
      const preview = await previewData(request.json() ?? {})
      return successfulResult(
        200,
        {
          kind: preview.kind,
          mode: preview.requirement.mode,
          requirement: publicRequirement(preview.requirement),
          payload: preview.payload,
          fieldSources: preview.fieldSources,
          missing: preview.missing,
          missingLabels: preview.missing.map((field) => ({
            field,
            label: FIELD_LABELS[field] || field,
          })),
          warnings: preview.warnings,
          idempotencyKey: preview.idempotencyKey,
          payloadHash: preview.payloadHash,
          process: preview.process,
        },
        requestId,
        'preview',
        preview.kind,
      )
    })
  }

  async function createRoute(request) {
    return runRoute(request, 'create', async (requestId) => {
      const input = request.json() ?? {}
      if (input.idempotencyKey) request.agentIdempotencyKey = input.idempotencyKey
      if (input.kind) request.agentKind = input.kind
      const result = await performCreate(input, requestId)
      return successfulResult(
        result.status,
        result.body,
        requestId,
        result.body.operation?.stage || 'create',
        input.kind,
      )
    })
  }

  async function operationRoute(request) {
    return runRoute(request, 'operation', async (requestId) => {
      const userId = await ensureUserId()
      const operation = await readOperation(
        userId,
        request.query?.idempotencyKey ?? request.query?.key,
      )
      if (!operation) {
        throw new WorkitemApiError('OPERATION_NOT_FOUND', '未找到对应的创建操作', {
          status: 404,
        })
      }
      return successfulResult(
        200,
        {
          operation: publicOperation(operation),
          ...(operation.stage === 'failed' ? { ok: false } : {}),
        },
        requestId,
        'operation',
      )
    })
  }

  async function linkRoute(request) {
    return runRoute(request, 'link', async (requestId) => {
      const body = request.json() ?? {}
      const key = text(body.idempotencyKey || request.query?.idempotencyKey)
      if (!key) throw new WorkitemApiError('IDEMPOTENCY_KEY_REQUIRED', '缺少 idempotencyKey')
      const userId = await ensureUserId()
      const operation = await readOperation(userId, key)
      if (!operation) {
        throw new WorkitemApiError('OPERATION_NOT_FOUND', '未找到对应的创建操作', {
          status: 404,
        })
      }
      const linked = await linkOperation(userId, operation, body.taskKey || request.query?.taskKey)
      return successfulResult(
        linked.stage === 'linkPending' ? 202 : 200,
        {
          operation: publicOperation(linked),
          linkPending: linked.stage === 'linkPending',
        },
        requestId,
        linked.stage,
        linked.kind,
      )
    })
  }

  return {
    status: statusRoute,
    requirement: requirementRoute,
    catalogProjects: catalogProjectsRoute,
    catalogModules: catalogModulesRoute,
    catalogUsers: catalogUsersRoute,
    catalogDictionaries: catalogDictionariesRoute,
    catalogFlows: catalogFlowsRoute,
    preview: previewRoute,
    create: createRoute,
    operation: operationRoute,
    link: linkRoute,
  }
}
