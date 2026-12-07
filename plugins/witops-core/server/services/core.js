import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerPanelRoutes } from '../routes/panel.js'
import { registerRoutes } from '../routes/index.js'
import { ApiError, createWitopsClient } from './witops-client.js'
import { createHostSession, resolveAuthMode } from './host-auth.js'
import { createLinkIndex } from './links.js'
import { createManualLink } from './manual-link.js'
import { createProvider } from './provider.js'
import { createDispatch } from './dispatch.js'
import { createAgentWorkitemApi } from './create-workitems.js'
import { createAgentSkillSync } from './agent-skill-sync.js'
import { DETAIL_TYPES, ITEM_KINDS, detailExtras, detailType, fetchDetail } from './detail.js'
import { resolveRequirement } from './mapper.js'
import { normalizeTasks } from './task-normalize.js'
import {
  asPositiveInt,
  calendarDate,
  detailOf,
  flattenTree,
  normalizeId,
  normalizeStatus,
  numberOrNull,
  pick,
  statusLabel,
  text,
} from './util.js'

const BASE_DIR = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

const DEFAULTS = {
  // 内置默认平台地址：宿主 plugins.json 里的 config.baseUrl 仍然优先覆盖。
  baseUrl: 'http://witops.weintdata.cn',
  gatewayPrefix: '/appgw',
  taskServicePrefix: '/weint-witops-service',
  adminServicePrefix: '/system-mng',
  webRoot: 'weint-witops-web',
  platform: 'MOM_WEB',
  path: '/weint-witops-web/dashboard/mine',
  repositoryId: '',
  userId: null,
  assignedToUserId: null,
  assignee: '',
  developerMap: {},
  skipIfNoAssignee: true,
  types: [0, 2, 3, 4],
  type: 4,
  status: '1,3',
  pageSize: 50,
  categoryScanSize: 200,
  maxItems: 200,
  maxPerSync: 50,
  cacheTtlMs: 60_000,
  linksSource: 'shadow',
  requestIntervalMs: 200,
  retries: 2,
  timeoutMs: 20_000,
  keepRaw: false,
  agentId: null,
  credentialSource: 'auto',
  accountSystemId: 'witops',
  accountSystemName: 'WitOps',
  credentials: { mode: 'password', account: '', password: '', token: '' },
  session: { persist: true },
  poll: { enabled: false, intervalMs: 1_800_000 },
}

function normalizeConfig(raw = {}) {
  const credentials = { ...DEFAULTS.credentials, ...(raw.credentials ?? {}) }
  credentials.mode = resolveAuthMode(credentials)
  return {
    ...DEFAULTS,
    ...raw,
    credentials,
    session: { ...DEFAULTS.session, ...(raw.session ?? {}) },
    poll: { ...DEFAULTS.poll, ...(raw.poll ?? {}) },
    developerMap: raw.developerMap && typeof raw.developerMap === 'object' ? raw.developerMap : {},
  }
}

export async function startWitopsCore(ctx, rawConfig) {
  const config = normalizeConfig({ ...rawConfig, ...(ctx.config ?? {}) })
  let accountCredential = null
  let accountsError = ''
  let accountsAvailable = false

  // 统一账号优先：成功则覆盖 config.credentials，失败按 credentialSource 回退本地。
  // 先算结果再一次性提交，避免事件回包期间状态短暂变空。
  let refreshSeq = 0
  async function refreshAccounts({ reason = 'startup' } = {}) {
    const seq = ++refreshSeq
    let next = null
    let error = ''
    if (config.credentialSource !== 'local') {
      try {
        const result = await ctx.capabilities.call('accounts.credentials', 'credential.resolve', {
          system: config.accountSystemId,
        })
        next = {
          accountId: text(result?.accountId),
          account: text(result?.username),
          password: text(result?.password),
          baseUrl: text(result?.baseUrl),
        }
      } catch (caught) {
        error = caught?.message || String(caught)
      }
    }
    if (seq !== refreshSeq) return
    accountCredential = next
    accountsError = error
    // 只有 accounts-core 未运行/能力不可用/系统未配置时视为“不展示统一账号”；
    // 系统已配置但未绑定账号仍算可用，面板会提示去绑定。
    const unavailable =
      /未运行|capability 不可用|CAPABILITY_UNAVAILABLE|系统不存在|系统已禁用/.test(error)
    accountsAvailable = Boolean(next) || (Boolean(error) && !unavailable)
    if (!next) {
      if (error) {
        ctx.log.info('统一账号不可用，按配置回退', {
          source: config.credentialSource,
          error,
          reason,
        })
      }
      return
    }
    config.credentials.account = next.account
    config.credentials.password = next.password
    config.credentials.mode = 'password'
    if (next.baseUrl) config.baseUrl = next.baseUrl
    ctx.log.info('统一账号凭据已生效', {
      system: config.accountSystemId,
      account: next.accountId,
      reason,
    })
  }

  await refreshAccounts()
  const client = createWitopsClient(config)
  // token 由宿主按当前用户保管，插件通过 ctx.currentCredential() 读取。
  const session = createHostSession({ ctx, client })
  const provider = createProvider({ ctx, config })
  const links = createLinkIndex({ ctx, config, provider })
  const readCache = new Map()
  let dispatch = null
  const READ_CACHE_MAX_ENTRIES = 400
  const READ_CACHE_MAX_PER_SCOPE = 80
  const storyIndexCaches = new Map()
  const storyIndexPromises = new Map()

  // 本机宿主单用户；缓存仍按 actor 分区，避免同一进程切换账号时串数据。
  function cacheScope() {
    const userId = text(ctx.currentActor?.()?.userId)
    return userId ? `user:${userId}` : null
  }

  function scopedKey(key) {
    const scope = cacheScope()
    return scope ? `${scope}\u0000${key}` : null
  }

  function clearScopedKeys(store, scope) {
    for (const key of [...store.keys()]) {
      if (key.startsWith(`${scope}\u0000`)) store.delete(key)
    }
  }

  function clearStoryCaches(scope) {
    for (const store of [storyIndexCaches, storyIndexPromises]) {
      for (const key of [...store.keys()]) {
        if (key === scope || key.startsWith(`${scope}\u0000`)) store.delete(key)
      }
    }
  }

  function trimReadCache(scope) {
    if (scope) {
      let count = 0
      for (const key of [...readCache.keys()]) {
        if (!key.startsWith(`${scope}\u0000`)) continue
        count += 1
        if (count > READ_CACHE_MAX_PER_SCOPE) readCache.delete(key)
      }
    }
    while (readCache.size > READ_CACHE_MAX_ENTRIES) {
      readCache.delete(readCache.keys().next().value)
    }
  }

  /** 只清当前 actor 的缓存；拿不到 actor 时不清，避免误伤其他账号。 */
  function clearReadCache() {
    const scope = cacheScope()
    if (!scope) return
    clearScopedKeys(readCache, scope)
    clearStoryCaches(scope)
  }

  function resetAllCaches() {
    readCache.clear()
    storyIndexCaches.clear()
    storyIndexPromises.clear()
  }

  // 统一账号变更后重算凭据（下次 ensureToken 用新密码登录），并丢掉旧缓存。
  ctx.events.on('accounts-core/changed', async () => {
    await refreshAccounts({ reason: 'accounts-changed' })
    resetAllCaches()
  })

  function cached(key) {
    const scoped = scopedKey(key)
    if (!scoped) return null
    const entry = readCache.get(scoped)
    if (!entry) return null
    if (Date.now() - entry.at > Number(config.cacheTtlMs || 0)) {
      readCache.delete(scoped)
      return null
    }
    return entry.value
  }

  function remember(key, value) {
    const scoped = scopedKey(key)
    if (!scoped) return value
    readCache.set(scoped, { at: Date.now(), value })
    trimReadCache(cacheScope())
    return value
  }

  dispatch = createDispatch({
    ctx,
    config,
    client,
    session,
    links,
    provider,
    onChanged: () => clearReadCache(),
  })

  const manualLink = createManualLink({
    ctx,
    config,
    links,
    provider,
    fetchItem: async (type, id) => {
      const found = await fetchDetail({ session, client, type, id })
      if (!found) return null
      return normalizeItem({ ...found.detail, type })
    },
    clearReadCache,
    logger: ctx.log,
  })

  // 与 witops-web 的 detailTypes 一致：0 工单 / 2 缺陷 / 3 需求 / 4 任务。
  const ALLOWED_TYPES = DETAIL_TYPES
  const PRIORITY_LABELS = { 1: 'P0', 2: 'P1', 3: 'P2', 4: 'P3' }

  function itemKind(type) {
    return ITEM_KINDS[type] ?? { kind: 'task', label: `类型 ${type}` }
  }

  function parseTypeList(value) {
    const raw = Array.isArray(value) ? value : text(value).split(',')
    return raw
      .map((part) => text(part))
      .filter(Boolean)
      .map((part) => Number(part))
      .filter((code) => Number.isInteger(code) && ALLOWED_TYPES.includes(code))
  }

  function normalizeFilters(input = {}) {
    const filters = {}
    for (const key of ['code', 'name', 'priority', 'status', 'categories', 'iterationId']) {
      const value = input[key]
      if (Array.isArray(value)) {
        const joined = value
          .map((part) => text(part))
          .filter(Boolean)
          .join(',')
        if (joined) filters[key] = joined
      } else if (text(value)) {
        filters[key] = text(value)
      }
    }
    if (input.allUsers === true || input.allUsers === '1' || input.allUsers === 1) {
      filters.assignedToUserId = 'all'
    } else if (text(input.assignedToUserId)) {
      filters.assignedToUserId = text(input.assignedToUserId)
    }
    return filters
  }

  function rowsOf(payload) {
    if (Array.isArray(payload)) return payload
    const rows = pick(payload, 'records', 'list', 'rows', 'data', 'items')
    return Array.isArray(rows) ? rows : []
  }

  function normalizeProjectTasks(payload, options) {
    return normalizeTasks(payload, options)
  }

  /** 面板行附上跳转链接：点标题直接开 WitOps 详情页。 */
  function withPanelLink(item) {
    return { ...item, url: itemLink(item.type, item.id) }
  }

  function itemLink(type, id) {
    const webRoot = text(config.webRoot).replace(/^\/+|\/+$/g, '')
    if (!config.baseUrl) return ''
    return `${String(config.baseUrl).replace(/\/+$/, '')}/#/${webRoot}/commonDetail/nodeTaskDetail/${type}/${id}`
  }

  function normalizeItem(record) {
    const type = numberOrNull(record?.type) ?? 4
    const id = normalizeId(pick(record, 'businessId', 'sourceId', 'id'))
    const requirement = resolveRequirement(record)
    const kind = itemKind(type)
    const priorityCode = numberOrNull(
      pick(record, 'priorityDicConfigCode', 'priorityCode', 'priority'),
    )
    return {
      kind: kind.kind,
      kindLabel: kind.label,
      type,
      typeName: text(pick(record, 'typeName')) || kind.label,
      id,
      code: text(pick(record, 'code', 'businessCode')) || id,
      title: text(pick(record, 'name', 'title')),
      status: statusLabel(pick(record, 'sourceStatusName', 'statusName', 'sourceStatus', 'status')),
      priority:
        text(pick(record, 'priorityName', 'priority')) || PRIORITY_LABELS[priorityCode] || '',
      category: text(pick(record, 'taskCategoryName', 'categoryDicConfigName', 'category')),
      categoryCode: text(pick(record, 'categoryDicConfigCode', 'categoryCode')),
      module: text(pick(record, 'projectModuleName', 'moduleName')),
      iteration: text(pick(record, 'iterationName', 'sprintName')),
      assignee: text(pick(record, 'assignedToUserName', 'assigneeName', 'assignee')),
      dueDate: calendarDate(
        pick(
          record,
          'expectCompleteTime',
          'expectFinishTime',
          'expectEndTime',
          'deadline',
          'planEndTime',
        ),
      ),
      mentionTime: text(pick(record, 'mentionTime')),
      storyId: requirement ? requirement.id : null,
      storyCode: requirement ? requirement.code : null,
      storyName: requirement && requirement.name ? requirement.name : null,
      storyUrl: requirement ? itemLink(3, requirement.id) : '',
      url: itemLink(type, id),
    }
  }

  async function mine({ types, filters, force = false } = {}) {
    const wanted = parseTypeList(types).length ? parseTypeList(types) : parseTypeList(config.types)
    const activeTypes = wanted.length ? wanted : [3, 4]
    const activeFilters = normalizeFilters(filters)
    const key = `mine:${activeTypes.join(',')}:${JSON.stringify(activeFilters)}`
    if (!force) {
      const hit = cached(key)
      if (hit) return hit
    }
    const items = []
    const seen = new Set()
    for (const type of activeTypes) {
      let current = 1
      let pages = 1
      while (current <= pages && items.length < Number(config.maxItems || 200)) {
        const page = await dispatch.fetchPage({
          type,
          page: current,
          filters: activeFilters,
        })
        pages = Math.max(1, page.pages)
        for (const record of page.records) {
          if (items.length >= Number(config.maxItems || 200)) break
          const item = normalizeItem(record)
          const itemId = `${item.type}:${item.id}`
          if (!item.id || seen.has(itemId)) continue
          seen.add(itemId)
          items.push(item)
        }
        current += 1
      }
    }
    for (const item of items) item.trellisTasks = await links.forItem(item)
    return remember(key, {
      userId: await session.resolveUserId(),
      items,
      types: activeTypes,
      filters: activeFilters,
      fetchedAt: new Date().toISOString(),
    })
  }

  function normalizeRequirement(detail, fallbackId) {
    const id = normalizeId(pick(detail, 'businessId', 'sourceId', 'id')) || fallbackId
    return {
      id,
      code: text(pick(detail, 'code', 'businessCode')) || id,
      title: text(pick(detail, 'name', 'title')),
      status: normalizeStatus(
        pick(detail, 'sourceStatusName', 'statusName', 'sourceStatus', 'status'),
      ),
      priority: text(pick(detail, 'priorityDicConfigCode', 'priorityName', 'priority')),
      assignee: text(pick(detail, 'assignedToUserName', 'assigneeName', 'assignee')),
      description: text(pick(detail, 'description', 'content')),
      url: itemLink(3, id),
    }
  }

  function normalizeStory(record, fallbackCode = '') {
    const id = normalizeId(pick(record, 'businessId', 'sourceId', 'id'))
    const value = normalizeRequirement(record, id)
    value.id = id
    value.code = text(pick(record, 'code', 'businessCode')) || fallbackCode || id
    return value
  }

  function storyRecords(data) {
    return Array.isArray(data) ? data : (data?.records ?? data?.list ?? [])
  }

  async function buildStoryIndex() {
    const index = new Map()
    let current = 1
    let pages = 1
    while (current <= Math.min(pages, 10)) {
      const data = await session.authorized((token) =>
        client.storyPage({ current, size: 200 }, { token }),
      )
      const records = storyRecords(data)
      for (const record of records) {
        const story = normalizeStory(record)
        if (story.id) index.set(story.id, story)
      }
      pages = Math.max(1, Number(data?.pages ?? 1))
      if (records.length < 200) break
      current += 1
    }
    return index
  }

  async function loadStoryIndex() {
    const scope = cacheScope()
    // 拿不到 actor 时只请求不写缓存，避免把上一个账号的数据写给下一个请求。
    if (!scope) return buildStoryIndex()
    const hit = storyIndexCaches.get(scope)
    if (hit && Date.now() - hit.at <= Number(config.cacheTtlMs || 0)) {
      return hit.value
    }
    const pending = storyIndexPromises.get(scope)
    if (pending) return pending
    const promise = buildStoryIndex()
      .then((index) => {
        storyIndexCaches.set(scope, { at: Date.now(), value: index })
        return index
      })
      .finally(() => storyIndexPromises.delete(scope))
    storyIndexPromises.set(scope, promise)
    return promise
  }

  function codeKey(value) {
    const match = /REQ[-_ ]?(\d+)/i.exec(text(value))
    return match ? `REQ-${Number(match[1])}` : text(value).toUpperCase()
  }

  function titleKey(value) {
    return text(value).replace(/\s+/g, '').toLowerCase()
  }

  function storyMatches(story, code, title) {
    const wantedCode = codeKey(code)
    if (wantedCode && (codeKey(story.code) === wantedCode || codeKey(story.id) === wantedCode)) {
      return true
    }
    return Boolean(title) && titleKey(story.title) === titleKey(title)
  }

  function storyRank(record, story, code, title) {
    let score = 0
    const wantedCode = codeKey(code)
    if (wantedCode && (codeKey(story.code) === wantedCode || codeKey(story.id) === wantedCode)) {
      score += 1000
    }
    if (title && titleKey(story.title) === titleKey(title)) score += 200
    if (record?.draftSourceId) score -= 500
    if (/草稿/.test(text(record?.sourceStatusName ?? record?.statusName ?? story.status))) {
      score -= 200
    }
    if (record?.detailData === true) score += 50
    if (story.id) score += 20
    if (story.assignee) score += 10
    if (record?.flowInstance) score += 10
    return score
  }

  async function resolveOne(code, title) {
    const key = `resolve:${text(code).toUpperCase()}:${text(title)}`
    const hit = cached(key)
    if (hit) return hit
    const queries = []
    if (text(title)) queries.push({ name: text(title) })
    else if (text(code)) queries.push({ code: text(code) })
    for (const query of queries) {
      try {
        const data = await session.authorized((token) =>
          client.storyPage({ current: 1, size: 50, ...query }, { token }),
        )
        let best = null
        for (const record of storyRecords(data)) {
          const story = normalizeStory(record, code)
          if (!storyMatches(story, code, title)) continue
          const rank = storyRank(record, story, code, title)
          if (!best || rank > best.rank) best = { story, rank }
        }
        if (best) return remember(key, best.story)
      } catch (error) {
        if (error?.authExpired) throw error
        ctx.log.warn('需求查询失败', {
          code,
          query: Object.keys(query).join(','),
          message: error.message,
        })
      }
    }
    if (text(title)) return null
    const index = await loadStoryIndex()
    for (const story of index.values()) {
      if (storyMatches(story, code, title)) return remember(key, story)
    }
    return null
  }

  function compactRequirement(value) {
    const rest = { ...value }
    delete rest.description
    return rest
  }

  async function resolveRequirements(params) {
    const input = (Array.isArray(params?.items) ? params.items : []).slice(0, 100)
    const resolved = input.map(() => null)
    let cursor = 0
    const worker = async () => {
      while (cursor < input.length) {
        const index = cursor
        cursor += 1
        const entry = input[index]
        const code = text(entry?.code)
        const title = text(entry?.title)
        if (!code && !title) {
          resolved[index] = { missing: { code, title, error: '缺少编号或标题' } }
          continue
        }
        try {
          const story = await resolveOne(code, title)
          resolved[index] = story
            ? { item: { ...compactRequirement(story), sourceCode: code, sourceTitle: title } }
            : { missing: { code, title, error: '未找到 需求' } }
        } catch (error) {
          resolved[index] = { missing: { code, title, error: error.message } }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, input.length) }, worker))
    return {
      items: resolved.filter((entry) => entry?.item).map((entry) => entry.item),
      missing: resolved.filter((entry) => entry?.missing).map((entry) => entry.missing),
    }
  }

  async function requirement(id) {
    const key = `requirement:${id}`
    const hit = cached(key)
    if (hit) return hit
    const raw = await session.authorized((token) => client.story({ id, type: 3 }, { token }))
    return remember(key, normalizeRequirement(detailOf(raw), id))
  }

  async function tree(id) {
    const key = `tree:${id}`
    const hit = cached(key)
    if (hit) return hit
    const raw = await session.authorized((token) => client.tree({ id, type: 3 }, { token }))
    const root = detailOf(raw)
    const nodes = flattenTree(root)
    const tasks = nodes.slice(1).filter((node) => node.type === 4 || node.type === 3)
    const totalHours =
      Number(root.childrenTotalWorkHour ?? 0) ||
      tasks.reduce((sum, node) => sum + Number(node.hours || 0), 0)
    const value = {
      requirement: compactRequirement(normalizeRequirement(root, id)),
      tasks,
      totalHours,
    }
    return remember(key, value)
  }

  async function taskDetail(id) {
    const raw = await session.authorized((token) => client.detail({ id, type: 4 }, { token }))
    const detail = detailOf(raw)
    const taskId = normalizeId(pick(detail, 'businessId', 'sourceId', 'id')) || id
    return {
      id: taskId,
      requirementId: normalizeId(pick(detail, 'parentId', 'storyId', 'requirementId')) || null,
      code: text(pick(detail, 'code', 'businessCode')) || taskId,
      title: text(pick(detail, 'name', 'title')),
      status: normalizeStatus(
        pick(detail, 'sourceStatusName', 'statusName', 'sourceStatus', 'status'),
      ),
      assignee: text(pick(detail, 'assignedToUserName', 'assigneeName', 'assignee')),
      hours: Number(detail.inputWorkHour ?? 0) || 0,
      description: text(pick(detail, 'description', 'content')),
      url: itemLink(4, taskId),
    }
  }

  async function requirementQuery(ids) {
    const wanted = [
      ...new Set((Array.isArray(ids) ? ids : []).map(normalizeId).filter(Boolean)),
    ].slice(0, 200)
    const items = []
    for (const id of wanted) {
      try {
        items.push(compactRequirement(await requirement(id)))
      } catch (error) {
        items.push({ id, error: error.message })
      }
    }
    return { items }
  }

  async function tasksByRequirement(requirementIds) {
    const wanted = [
      ...new Set(
        (Array.isArray(requirementIds) ? requirementIds : []).map(normalizeId).filter(Boolean),
      ),
    ].slice(0, 100)
    const items = []
    for (const id of wanted) {
      try {
        const value = await tree(id)
        items.push({ requirementId: id, tasks: value.tasks })
      } catch (error) {
        items.push({ requirementId: id, tasks: [], error: error.message })
      }
    }
    return { items }
  }

  async function worklogSummary(ids) {
    const wanted = [
      ...new Set((Array.isArray(ids) ? ids : []).map(normalizeId).filter(Boolean)),
    ].slice(0, 100)
    const items = []
    for (const id of wanted) {
      try {
        const value = await tree(id)
        items.push({ id, totalHours: value.totalHours })
      } catch (error) {
        items.push({ id, totalHours: 0, error: error.message })
      }
    }
    return { items }
  }

  async function updateRequirementStatus(params) {
    const id = normalizeId(params?.id)
    if (!id) throw ctx.error(1002, '缺少需求 id')
    const status = params?.status
    const data = await session.authorized((token) =>
      client.storyUpdate(
        {
          id,
          sourceStatus: status,
          status,
          ...(params?.comment ? { comment: params.comment } : {}),
        },
        { token },
      ),
    )
    clearReadCache()
    return { id, status, result: data ?? null }
  }

  async function updateTaskStatus(params) {
    const id = normalizeId(params?.id)
    if (!id) throw ctx.error(1002, '缺少任务 id')
    const status = params?.status
    const data = await session.authorized((token) =>
      client.taskUpdate(
        {
          id,
          sourceStatus: status,
          status,
          ...(params?.comment ? { comment: params.comment } : {}),
        },
        { token },
      ),
    )
    clearReadCache()
    return { id, status, result: data ?? null }
  }

  async function assignTask(params) {
    const id = normalizeId(params?.id)
    if (!id) throw ctx.error(1002, '缺少任务 id')
    const assigneeId = numberOrNull(params?.assigneeId)
    if (assigneeId === null) throw ctx.error(1002, '缺少 assigneeId')
    const data = await session.authorized((token) =>
      client.taskUpdate(
        {
          id,
          assignedToUserId: assigneeId,
        },
        { token },
      ),
    )
    clearReadCache()
    return { id, assigneeId, result: data ?? null }
  }

  async function previewMany(params = {}) {
    const items = dispatch.normalizeItems(params).slice(0, 50)
    if (!items.length) throw ctx.error(1002, '需要 items / businessIds / businessId')
    const results = []
    for (const item of items) {
      try {
        results.push({ ...item, ...(await dispatch.previewOne(item)) })
      } catch (error) {
        if (error?.authExpired) throw error
        results.push({ ...item, status: 'failed', reason: error.message })
      }
    }
    return { results }
  }

  async function authStatus() {
    return {
      ...session.status(),
      hasStoredPassword: await session.hasStoredPassword(),
      credentialSource: accountCredential ? 'accounts' : 'local',
      accountSystemId: config.accountSystemId,
      accountsError: accountsError || null,
    }
  }

  ctx.capabilities.register('witops.workitems', {
    mine: (params) => mine({ types: params?.types, force: params?.force === true }),
    'requirement.get': (params) => requirement(normalizeId(params?.id)),
    'requirement.query': (params) => requirementQuery(params?.ids),
    'requirement.resolve': (params) => resolveRequirements(params),
    'requirement.tree': (params) => tree(normalizeId(params?.id)),
    'task.listByRequirement': (params) => tasksByRequirement(params?.requirementIds),
    'task.get': (params) => taskDetail(normalizeId(params?.id)),
  })

  ctx.capabilities.register('witops.worklogs', {
    summary: (params) => worklogSummary(params?.ids),
  })

  ctx.capabilities.register('witops.actions', {
    'requirement.updateStatus': updateRequirementStatus,
    'task.updateStatus': updateTaskStatus,
    'task.assign': assignTask,
  })

  ctx.capabilities.register('witops.dispatch', {
    preview: (params) => previewMany(params),
    'task.create': (params) =>
      dispatch.createOne({
        type: params?.type,
        businessId: normalizeId(params?.businessId ?? params?.id),
        repositoryId: params?.repositoryId,
        baseBranch: params?.baseBranch,
        priority: params?.priority,
        assignee: params?.assignee,
        rememberBinding: params?.rememberBinding,
        includeChildren: params?.includeChildren,
        taskType: params?.taskType,
        workType: params?.workType,
      }),
    'developers.list': (params) => dispatch.listDevelopers({ repositoryId: params?.repositoryId }),
    'developer.bind': (params) => dispatch.bindDeveloper(params ?? {}),
    'task.batchCreate': (params) => dispatch.createBatch(dispatch.normalizeItems(params ?? {})),
    'task.syncRecent': (params) =>
      dispatch.syncRecent({ size: params?.size, repositoryId: params?.repositoryId }),
    'imported.list': (params) => dispatch.importedList({ limit: params?.limit }),
    'auth.login': async (params) => {
      await session.login({
        account: params?.account,
        password: params?.password,
        remember: params?.remember === true,
        source: 'panel',
      })
      return authStatus()
    },
    'auth.logout': () => session.logout(),
    'auth.status': () => authStatus(),
  })

  function respond(status, body, type = 'application/json; charset=utf-8') {
    return { status, headers: { 'content-type': type }, body }
  }

  const agentApi = createAgentWorkitemApi({
    ctx,
    config,
    client,
    session,
    itemLink,
  })
  const agentSkillSync = createAgentSkillSync({
    ctx,
    skillDir: path.join(BASE_DIR, 'agent-skill', 'witops-workitem'),
    logger: ctx.log,
  })

  async function agentStatus(request) {
    const result = await agentApi.status(request)
    if (!result?.body || typeof result.body !== 'object') return result
    let projects = []
    try {
      projects = (await ctx.capabilities.call('trellis.projects', 'list'))?.projects ?? []
    } catch {
      // 项目列表只用于 CLI 推导 Trellis taskKey，失败不阻塞登录检查。
    }
    return {
      ...result,
      body: {
        ...result.body,
        defaultRepositoryId: config.repositoryId || projects[0]?.repositoryId || null,
        projects,
        agentSkills: agentSkillSync.status(),
      },
    }
  }

  /** 平台 ID 多数是数字串，但项目白名单偶尔给字符串 id，统一按“能转就转”处理。 */
  function numericId(value) {
    const raw = text(value)
    return /^\d+$/.test(raw) ? Number(raw) : raw
  }

  function failure(error, fallbackStatus = 502) {
    let status = fallbackStatus
    if (error?.code === 1001) status = 401
    else if (error?.code === 1002) status = 400
    // PluginError 把细节放在 detail 上；宿主靠 detail.reason 区分"密码错"和"连接断开"。
    const detail = error?.detail ?? error?.data ?? null
    return respond(status, { error: error.message, code: error.code ?? null, detail })
  }

  function asset(name, type) {
    try {
      return respond(200, fs.readFileSync(path.join(BASE_DIR, 'panel', name), 'utf8'), type)
    } catch {
      return respond(404, { error: 'not found' })
    }
  }

  registerPanelRoutes(ctx, { asset })
  const routesApi = {
    refreshAccounts,
    clearReadCache,
    cached,
    remember,
    parseTypeList,
    rowsOf,
    normalizeProjectTasks,
    withPanelLink,
    normalizeItem,
    mine,
    requirement,
    previewMany,
    authStatus,
    respond,
    agentStatus,
    numericId,
    failure,
    ctx,
    config,
    session,
    client,
    dispatch,
    links,
    manualLink,
    agentApi,
    agentSkillSync,
    ApiError,
    getAccountCredential: () => accountCredential,
    getAccountsError: () => accountsError,
    getAccountsAvailable: () => accountsAvailable,
  }
  registerRoutes(ctx, routesApi)

  await agentSkillSync.reconcile('startup').catch(() => {})
  agentSkillSync.start({ reconcileOnStart: false })

  if (config.poll?.enabled) {
    const intervalMs = asPositiveInt(config.poll.intervalMs, 1_800_000)
    const timer = ctx.schedule.every(intervalMs, async () => {
      try {
        const result = await dispatch.syncRecent()
        ctx.log.info('轮询同步完成', { ...result.summary, total: result.total })
      } catch (error) {
        ctx.log.error('轮询同步失败', { message: error.message })
      }
    })
    ctx.effect(() => ctx.schedule.cancel(timer))
  }

  ctx.log.info('witops-core 已启动', {
    baseUrl: config.baseUrl,
    authMode: 'host',
    repositoryId: config.repositoryId || null,
    poll: config.poll?.enabled ?? false,
    agentSkills: agentSkillSync.status(),
  })
}
