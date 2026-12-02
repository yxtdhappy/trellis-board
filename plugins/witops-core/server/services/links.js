/**
 * Trellis ↔ WitOps 关联索引。
 *
 * 唯一真源是 `task.json.meta.witops`：businessId 用于任务，storyId 用于需求。
 * 缓存只是加速，丢了可以从 task.json 重建（不再依赖插件私有 store）。
 */
import { normalizeId } from './util.js'

export function createLinkIndex({ ctx, config, provider = null }) {
  let cache = null
  let pending = null

  // file：只读 task.json（历史行为）；shadow：服务端为准、文件兜底；server：只读服务端。
  const source = String(config.linksSource || 'file')
    .trim()
    .toLowerCase()

  function ttl() {
    return Number(config.cacheTtlMs || 0)
  }

  function fresh() {
    return Boolean(cache) && Date.now() - cache.at <= ttl()
  }

  function parseRef(ref) {
    const text = String(ref || '')
    const index = text.indexOf(':')
    if (index <= 0) return { kind: null, id: null }
    return { kind: text.slice(0, index), id: normalizeId(text.slice(index + 1)) }
  }

  async function loadServerLinks() {
    const byBusinessId = new Map()
    const byStoryId = new Map()
    if (!provider || !provider.available()) return { byBusinessId, byStoryId }
    const result = await provider.list({})
    for (const row of result?.items ?? []) {
      const { kind, id } = parseRef(row.ref)
      if (!id) continue
      const payload = row.payload || {}
      const link = {
        taskKey: row.taskKey,
        title: payload.title ?? null,
        status: payload.status ?? null,
        assignee: payload.assignee ?? null,
        archived: Boolean(row.archived),
        code: payload.code ?? null,
        type: kind === 'requirement' ? 3 : (payload.type ?? null),
        businessId: kind === 'requirement' ? null : id,
        storyId: kind === 'requirement' ? id : normalizeId(payload.storyId) || null,
        storyCode: payload.storyCode ?? null,
        storyName: payload.storyName ?? null,
        dueDate: payload.dueDate ?? null,
        url: payload.url ?? null,
        namespace: row.namespace,
        linkId: row.id,
        state: row.state,
      }
      if (link.businessId) {
        if (!byBusinessId.has(link.businessId)) byBusinessId.set(link.businessId, [])
        byBusinessId.get(link.businessId).push(link)
      }
      if (link.storyId) {
        if (!byStoryId.has(link.storyId)) byStoryId.set(link.storyId, [])
        byStoryId.get(link.storyId).push(link)
      }
    }
    return { byBusinessId, byStoryId }
  }

  async function load(force = false) {
    if (!force && fresh()) return cache.value
    if (pending) return pending
    pending = (async () => {
      const tasks = await ctx.tasks.list({ includeArchived: true, scope: 'all' })
      const server = source === 'file' ? null : await loadServerLinks().catch(() => null)
      if (source === 'server' && server) {
        cache = { at: Date.now(), value: { ...server, tasks } }
        return cache.value
      }
      const byBusinessId = new Map()
      const byStoryId = new Map()
      for (const task of tasks) {
        const meta = task.meta?.witops
        if (!meta) continue
        const link = {
          taskKey: task.taskKey,
          title: task.title,
          status: task.status,
          assignee: task.assignee,
          archived: Boolean(task.archived),
          code: meta.code ?? null,
          type: meta.type ?? null,
          businessId: normalizeId(meta.businessId),
          storyId: normalizeId(meta.storyId),
          storyCode: normalizeId(meta.storyCode),
          storyName: meta.storyName ?? null,
          dueDate: meta.dueDate ?? null,
          url: meta.url ?? null,
        }
        const businessId = normalizeId(meta.businessId)
        if (businessId) {
          if (!byBusinessId.has(businessId)) byBusinessId.set(businessId, [])
          byBusinessId.get(businessId).push(link)
        }
        const storyId = normalizeId(meta.storyId)
        if (storyId) {
          if (!byStoryId.has(storyId)) byStoryId.set(storyId, [])
          byStoryId.get(storyId).push(link)
        }
      }
      if (server) {
        // shadow 模式：文件事实优先保留，服务端只补状态（state/conflict）与文件缺失的行。
        const merge = (target, incoming) => {
          for (const [id, group] of incoming) {
            const existing = target.get(id) ?? []
            const byKey = new Map(existing.map((item) => [item.taskKey, item]))
            for (const link of group) {
              const local = byKey.get(link.taskKey)
              if (local) {
                if (!local.state && link.state) local.state = link.state
                if (!local.linkId) local.linkId = link.linkId
                continue
              }
              existing.push(link)
            }
            target.set(id, existing)
          }
        }
        merge(byBusinessId, server.byBusinessId)
        merge(byStoryId, server.byStoryId)
      }
      cache = { at: Date.now(), value: { byBusinessId, byStoryId, tasks } }
      return cache.value
    })()
    try {
      return await pending
    } finally {
      pending = null
    }
  }

  async function forItem(item) {
    const links = await load()
    const found = []
    if (item.type === 3) found.push(...(links.byStoryId.get(item.id) ?? []))
    found.push(...(links.byBusinessId.get(item.id) ?? []))
    const unique = new Map()
    for (const link of found) unique.set(link.taskKey, link)
    return [...unique.values()]
  }

  async function find({ type, businessId }) {
    const id = normalizeId(businessId)
    if (!id) return []
    const links = await load()
    const found = [...(links.byBusinessId.get(id) ?? [])]
    if (Number(type) === 3) found.push(...(links.byStoryId.get(id) ?? []))
    const unique = new Map()
    for (const link of found) unique.set(link.taskKey, link)
    return [...unique.values()]
  }

  async function listImported({ limit = 200 } = {}) {
    const links = await load()
    const seen = new Set()
    const items = []
    for (const group of links.byBusinessId.values()) {
      for (const link of group) {
        if (seen.has(link.taskKey)) continue
        seen.add(link.taskKey)
        items.push(link)
      }
    }
    items.sort((left, right) => String(left.taskKey).localeCompare(String(right.taskKey)))
    return items.slice(0, Math.max(1, Number(limit) || 200))
  }

  function invalidate() {
    cache = null
  }

  return { load, forItem, find, listImported, invalidate }
}
