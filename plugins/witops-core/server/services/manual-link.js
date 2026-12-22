/**
 * 手动关联 WitOps 工作项与 Trellis 任务。
 *
 * 关联的权威事实在 DB（`task_external_ref`）：先 claim，成功即关联成功。
 * 活跃任务再 best-effort 镜像到 task.json；归档任务只写 DB，不碰文件。
 */
import { normalizeId } from './util.js'
import { refOf } from './provider.js'

const ALLOWED_TYPES = new Set([0, 2, 3, 4])
const DEFAULT_LIMIT = 200
const MAX_LIMIT = 500

export class ManualLinkError extends Error {
  constructor(status, code, message, detail = null) {
    super(message)
    this.name = 'ManualLinkError'
    this.status = status
    this.code = code
    this.detail = detail
  }
}

function text(value) {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

function typeOf(value) {
  const type = Number(value)
  return ALLOWED_TYPES.has(type) ? type : null
}

function taskKeyOf(value) {
  const key = text(value)
  const index = key.indexOf('::')
  if (index <= 0 || index >= key.length - 2) return null
  return key
}

function externalOf(task) {
  return Array.isArray(task?.meta?.external) ? task.meta.external : []
}

function isNotFound(error) {
  return Number(error?.status) === 404 || error?.code === 'NOT_FOUND'
}

export function createManualLink({
  ctx,
  config = {},
  links,
  provider,
  fetchItem,
  clearReadCache = () => {},
  logger = ctx?.log ?? console,
}) {
  const namespace = provider?.namespace ?? 'witops@prod'

  function describeTask(task) {
    return {
      taskKey: task.taskKey,
      taskUid: task.taskUid ?? null,
      title: task.title,
      status: task.status,
      assignee: task.assignee ?? null,
      archived: Boolean(task.archived),
    }
  }

  async function resolveTask({ repositoryId, taskKey }) {
    let getError = null
    try {
      const task = await ctx.tasks.get({ taskKey })
      return {
        taskKey: task.taskKey ?? taskKey,
        taskUid: text(task.uid) || text(task.taskId) || null,
        title: task.title,
        status: task.status,
        assignee: task.assignee ?? null,
        archived: Boolean(task.archived),
        meta: task.meta ?? {},
        source: 'file',
      }
    } catch (error) {
      getError = error
      if (!isNotFound(error)) {
        // 文件服务对归档任务通常报 1002/任务不存在；统一落到索引查询再判断。
        if (!/任务不存在|not found/i.test(error?.message ?? '')) throw error
      }
    }
    if (typeof ctx.tasks.search !== 'function') {
      throw (
        getError ??
        new ManualLinkError(404, 'TRELLIS_TASK_NOT_FOUND', `Trellis 任务不存在: ${taskKey}`)
      )
    }
    const page = await ctx.tasks.search({
      repositoryId,
      query: taskKey,
      includeArchived: true,
      limit: 50,
    })
    const hit = (page?.items ?? []).find((item) => item.taskKey === taskKey)
    if (!hit) {
      throw (
        getError ??
        new ManualLinkError(404, 'TRELLIS_TASK_NOT_FOUND', `Trellis 任务不存在: ${taskKey}`)
      )
    }
    return { ...hit, meta: null, source: 'index' }
  }

  function occupiedMap(rows) {
    const map = new Map()
    for (const row of rows ?? []) {
      const key = text(row?.taskUid) || text(row?.taskKey)
      if (!key || map.has(key)) continue
      const ref = text(row.ref)
      const separator = ref.indexOf(':')
      map.set(key, {
        ref,
        type: row.payload?.type ?? (ref.startsWith('requirement:') ? 3 : null),
        businessId: separator > 0 ? ref.slice(separator + 1) : null,
        code: row.payload?.code ?? null,
        title: row.payload?.title ?? null,
      })
    }
    return map
  }

  async function listTasks(params = {}) {
    const repositoryId = text(params.repositoryId) || text(config.repositoryId)
    if (!repositoryId) {
      throw new ManualLinkError(400, 'INVALID_REPOSITORY', '缺少 repositoryId')
    }
    const query = text(params.query)
    const includeArchived =
      params.includeArchived === true ||
      params.includeArchived === '1' ||
      params.includeArchived === 1
    const limit = Math.min(Math.max(Number(params.limit) || DEFAULT_LIMIT, 1), MAX_LIMIT)

    let items = []
    let truncated = false
    if (typeof ctx.tasks.search === 'function') {
      const page = await ctx.tasks.search({ repositoryId, query, includeArchived, limit })
      items = page?.items ?? []
      truncated = Boolean(page?.truncated)
    } else {
      const tasks = await ctx.tasks.list({ repositoryId, includeArchived })
      const needle = query.toLowerCase()
      const filtered = tasks.filter((task) => {
        if (!query) return true
        return [task.title, task.relativeDir, task.taskKey].some((value) =>
          String(value ?? '')
            .toLowerCase()
            .includes(needle),
        )
      })
      items = filtered.slice(0, limit).map((task) => ({
        taskUid: task.uid || task.taskId || task.relativeDir,
        taskKey: task.taskKey,
        projectId: task.projectId,
        relativeDir: task.relativeDir,
        title: task.title,
        status: task.status,
        assignee: task.assignee,
        archived: Boolean(task.archived),
      }))
      truncated = filtered.length > items.length
    }

    const rows = await provider.list({}).catch(() => ({ items: [] }))
    const occupied = occupiedMap(rows?.items)

    return {
      repositoryId,
      items: items.slice(0, limit).map((task) => ({
        taskUid: task.taskUid ?? null,
        taskKey: task.taskKey,
        projectId: task.projectId ?? repositoryId,
        relativeDir: task.relativeDir ?? null,
        title: task.title,
        status: task.status,
        assignee: task.assignee ?? null,
        archived: Boolean(task.archived),
        witops: occupied.get(task.taskUid) ?? occupied.get(task.taskKey) ?? null,
      })),
      total: items.length,
      truncated,
    }
  }

  async function mirrorToFile({ task, item, repositoryId, taskKey, ref, type, id, payload }) {
    const previous =
      task.meta?.witops && typeof task.meta.witops === 'object' ? task.meta.witops : {}
    const same =
      previous.businessId != null &&
      String(previous.businessId) === String(id) &&
      (previous.type == null || Number(previous.type) === type)
    const now = new Date().toISOString()
    const witops = same
      ? {
          ...previous,
          status: item.status,
          priority: item.priority,
          dueDate: item.dueDate,
          url: item.url,
          syncStatus: 'linked',
          linkedAt: now,
          source: 'manual',
        }
      : {
          type,
          typeName: item.typeName,
          businessId: String(id),
          code: item.code,
          url: item.url,
          storyId: type === 3 ? String(id) : item.storyId,
          storyCode: type === 3 ? item.code : item.storyCode,
          storyName: type === 3 ? item.title : item.storyName,
          status: item.status,
          priority: item.priority,
          dueDate: item.dueDate,
          syncStatus: 'linked',
          linkedAt: now,
          source: 'manual',
        }
    const external = externalOf(task).filter((entry) => entry?.namespace !== namespace)
    external.push({ namespace, ref, payload })
    await ctx.tasks.updateMeta({
      repositoryId,
      taskKey,
      meta: { witops, external },
    })
  }

  async function link(params = {}) {
    const type = typeOf(params.type)
    const id = normalizeId(params.id)
    const taskKey = taskKeyOf(params.taskKey)
    if (type === null) {
      throw new ManualLinkError(400, 'INVALID_TYPE', 'type 必须是 0/2/3/4 之一')
    }
    if (!id) throw new ManualLinkError(400, 'INVALID_ID', '缺少工作项 id')
    if (!taskKey) {
      throw new ManualLinkError(400, 'INVALID_TASK_KEY', 'taskKey 必须是 <项目>::<任务目录>')
    }
    const repositoryId = taskKey.slice(0, taskKey.indexOf('::'))

    const item = await fetchItem(type, id)
    if (!item) {
      throw new ManualLinkError(404, 'WITOPS_ITEM_NOT_FOUND', `平台工作项不存在: ${id}`)
    }

    const task = await resolveTask({ repositoryId, taskKey })
    if (!task.taskUid) {
      throw new ManualLinkError(400, 'TRELLIS_TASK_UID_MISSING', '任务缺少 uid/id，无法关联')
    }
    const ref = refOf({ type, businessId: id })
    if (!ref) throw new ManualLinkError(400, 'INVALID_ID', '无法生成外部引用')

    const holder = await provider.find({ type, businessId: id }).catch(() => null)
    const holderSameTask =
      holder?.taskUid && task.taskUid && String(holder.taskUid) === String(task.taskUid)
    if (holder?.taskKey && holder.taskKey !== taskKey && !holderSameTask) {
      throw new ManualLinkError(409, 'WITOPS_ITEM_LINKED', `工作项已关联任务 ${holder.taskKey}`, {
        taskKey: holder.taskKey,
      })
    }
    if (
      task.source === 'file' &&
      task.meta?.witops?.businessId != null &&
      (String(task.meta.witops.businessId) !== String(id) ||
        (task.meta.witops.type != null && Number(task.meta.witops.type) !== type))
    ) {
      throw new ManualLinkError(
        409,
        'TRELLIS_TASK_OCCUPIED',
        `任务已关联工作项 ${task.meta.witops.businessId}`,
        { businessId: String(task.meta.witops.businessId) },
      )
    }
    const all = await provider.list({}).catch(() => ({ items: [] }))
    const occupied = (all?.items ?? []).find(
      (row) =>
        row.ref !== ref &&
        ((row.taskUid && task.taskUid && String(row.taskUid) === String(task.taskUid)) ||
          row.taskKey === taskKey),
    )
    if (occupied) {
      throw new ManualLinkError(409, 'TRELLIS_TASK_OCCUPIED', `任务已关联 ${occupied.ref}`, {
        ref: occupied.ref,
      })
    }

    const payload = {
      title: task.title,
      status: task.status,
      assignee: task.assignee ?? null,
      archived: Boolean(task.archived),
      code: item.code ?? null,
      type,
      storyId: type === 3 ? String(id) : (item.storyId ?? null),
      storyCode: type === 3 ? item.code : (item.storyCode ?? null),
      storyName: type === 3 ? item.title : (item.storyName ?? null),
      dueDate: item.dueDate ?? null,
      priority: item.priority ?? null,
      url: item.url ?? null,
    }
    const claimed = await provider.claim({
      projectId: repositoryId,
      taskUid: task.taskUid,
      taskKey,
      type,
      businessId: id,
      archived: Boolean(task.archived),
      payload,
    })
    if (claimed?.skipped) {
      throw new ManualLinkError(503, 'EXTERNAL_UNAVAILABLE', '当前模式不支持外部关联能力')
    }

    let syncStatus = 'db-only'
    let mirrorError = null
    if (!task.archived && task.source === 'file') {
      try {
        await mirrorToFile({ task, item, repositoryId, taskKey, ref, type, id, payload })
        syncStatus = 'mirrored'
      } catch (error) {
        mirrorError = error?.message ?? String(error)
        logger?.warn?.('手动关联已写 DB，但 task.json 镜像失败', {
          taskKey,
          message: mirrorError,
        })
      }
    }

    links.invalidate()
    clearReadCache()
    return {
      ok: true,
      link: describeTask(task),
      syncStatus,
      mirrorError,
    }
  }

  async function unlink(params = {}) {
    const type = typeOf(params.type)
    const id = normalizeId(params.id)
    if (type === null) {
      throw new ManualLinkError(400, 'INVALID_TYPE', 'type 必须是 0/2/3/4 之一')
    }
    if (!id) throw new ManualLinkError(400, 'INVALID_ID', '缺少工作项 id')

    const row = await provider.find({ type, businessId: id }).catch(() => null)
    const taskKey = taskKeyOf(params.taskKey) || taskKeyOf(row?.taskKey)
    if (!taskKey) {
      throw new ManualLinkError(400, 'INVALID_TASK_KEY', 'taskKey 必须是 <项目>::<任务目录>')
    }
    const repositoryId = taskKey.slice(0, taskKey.indexOf('::'))

    let task = null
    try {
      task = await resolveTask({ repositoryId, taskKey })
    } catch {
      // 任务可能已归档/不可读；以 DB 行是否可撤销为准。
      task = null
    }

    const sameTask = row?.taskUid && task?.taskUid && String(row.taskUid) === String(task.taskUid)
    if (row?.taskKey && row.taskKey !== taskKey && !sameTask) {
      throw new ManualLinkError(409, 'LINK_MISMATCH', `工作项关联的是任务 ${row.taskKey}`, {
        taskKey: row.taskKey,
      })
    }

    if (task?.source === 'file') {
      const current = task.meta?.witops?.businessId
      if (current != null && String(current) !== String(id)) {
        throw new ManualLinkError(409, 'LINK_MISMATCH', `任务关联的是工作项 ${current}`, {
          businessId: String(current),
        })
      }
      const hasExternal = externalOf(task).some((entry) => entry?.namespace === namespace)
      if (current != null || hasExternal) {
        const external = externalOf(task).filter((entry) => entry?.namespace !== namespace)
        await ctx.tasks.updateMeta({
          repositoryId,
          taskKey,
          meta: { witops: null, external },
        })
      }
    }

    let externalUnbound = true
    let unbindError = null
    if (row?.id) {
      try {
        await provider.unbind(row.id)
      } catch (error) {
        externalUnbound = false
        unbindError = error?.message ?? String(error)
        logger?.warn?.('手动解除关联：平台解绑失败', { taskKey, message: unbindError })
      }
    }

    links.invalidate()
    clearReadCache()
    return { ok: true, removed: true, externalUnbound, error: unbindError }
  }

  return { listTasks, link, unlink }
}
