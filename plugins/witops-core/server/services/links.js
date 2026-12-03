/**
 * Trellis ↔ WitOps 关联索引。
 *
 * 自动关联的事实仍来自 `task.json.meta.witops`；手动关联以 DB `task_external_ref` 为准，
 * 归档任务只存在 DB 里。`shadow` 模式把两者合并：文件行优先，服务端补状态与缺失行。
 */
import { normalizeId } from './util.js'

export function createLinkIndex({ ctx, config, provider = null }) {
  let cache = null
  let pending = null

  // file：只读 task.json（历史行为）；shadow：文件优先、服务端补缺；server：只读服务端。
  const source = String(config.linksSource || 'shadow')
    .trim()
    .toLowerCase()

  function ttl() {
    return Number(config.cacheTtlMs || 0)
  }

  function fresh() {
    return Boolean(cache) && Date.now() - cache.at <= ttl()
  }

  function linkKey(link) {
    return link?.taskUid || link?.taskKey || ''
  }

  function mergeLink(target, incoming) {
    if (!target) return incoming
    if (!target.taskUid && incoming.taskUid) target.taskUid = incoming.taskUid
    if (!target.linkId && incoming.linkId) target.linkId = incoming.linkId
    if (!target.state && incoming.state) target.state = incoming.state
    if (!target.namespace && incoming.namespace) target.namespace = incoming.namespace
    if (incoming.archived) target.archived = true
    return target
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
        taskUid: row.taskUid ?? null,
        taskKey: row.taskKey,
        relativeDir: row.taskKey ? String(row.taskKey).split('::')[1] || null : null,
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
          taskUid: task.uid || task.taskId || null,
          taskKey: task.taskKey,
          relativeDir: task.relativeDir ?? null,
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
            const byKey = new Map(existing.map((item) => [linkKey(item), item]))
            for (const link of group) {
              const local = byKey.get(linkKey(link))
              if (local) {
                mergeLink(local, link)
                continue
              }
              existing.push(link)
              byKey.set(linkKey(link), link)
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
    for (const link of found) unique.set(linkKey(link), mergeLink(unique.get(linkKey(link)), link))
    return [...unique.values()]
  }

  async function find({ type, businessId }) {
    const id = normalizeId(businessId)
    if (!id) return []
    const links = await load()
    const found = [...(links.byBusinessId.get(id) ?? [])]
    if (Number(type) === 3) found.push(...(links.byStoryId.get(id) ?? []))
    const unique = new Map()
    for (const link of found) unique.set(linkKey(link), mergeLink(unique.get(linkKey(link)), link))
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
