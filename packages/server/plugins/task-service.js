import fs from 'node:fs'
import path from 'node:path'
import { createTask, assignTask } from '../actions.js'
import { createExecutionStore } from '../execution-store.js'
import { getManualRecord, setManualStage } from '../metadata.js'
import { appError, invalidParams, ERROR_CODES } from './protocol.js'

const MAX_TASKS_PER_LIST = 500
const ACTIVE_STATUSES = new Set(['planning', 'in_progress', 'blocked'])
// 插件可写入的 meta 键：平台命名空间（witops / external）与协作标记（agent）。
const ALLOWED_META_KEYS = new Set(['external', 'agent'])

/** `meta.external` 是「任务 ↔ 外部内容」关联的通用形状，键与取值均不透明。 */
function assertExternalMeta(value) {
  if (!Array.isArray(value)) throw invalidParams('meta.external 必须是数组')
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw invalidParams('meta.external 的每一项必须是对象')
    }
    const namespace = String(entry.namespace ?? '').trim()
    const ref = String(entry.ref ?? '').trim()
    if (!namespace || !ref) throw invalidParams('meta.external 需要 namespace 与 ref')
  }
}

function datePrefix(now = new Date()) {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${month}-${day}`
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

// 看板缓存可能尚未建立，DoR 缺口要能从任务目录直接判定，不能只依赖 boardProvider。
function fileDorGapCount(full, task) {
  if (task?.status !== 'planning') return 0
  let gaps = 0
  const prd = readText(path.join(full, 'prd.md')).trim()
  // WitOps 同步的 prd.md 只是占位，真正的 PRD 由 Trellis 当前的规划流程生成。
  const placeholder = /prd\.md 尚未生成|平台原文在 `task\.md`/.test(prd)
  if (prd.length < 20 || placeholder) gaps += 1
  if (!fs.existsSync(path.join(full, 'implement.md'))) gaps += 1
  return gaps
}

function writeJsonAtomic(file, value) {
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  fs.renameSync(temporary, file)
}

function writeTextAtomic(file, value) {
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temporary, value, 'utf8')
  fs.renameSync(temporary, file)
}

function isInside(target, parent) {
  const relative = path.relative(parent, target)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

function taskDirectory(root, relativeDir) {
  if (typeof relativeDir !== 'string' || !relativeDir.trim()) {
    throw invalidParams('任务目录不能为空')
  }
  if (relativeDir.includes('..') || relativeDir.includes('\\')) {
    throw invalidParams('任务目录必须是 .trellis/tasks 下的相对路径')
  }
  const tasksRoot = path.resolve(root, '.trellis', 'tasks')
  const full = path.resolve(tasksRoot, relativeDir)
  if (!isInside(full, tasksRoot)) throw invalidParams('任务目录越出 .trellis/tasks')
  return full
}

function normalizeTaskKey(projectId, relativeDir) {
  return `${projectId}::${relativeDir}`
}

function splitTaskKey(taskKey) {
  if (typeof taskKey !== 'string' || !taskKey.includes('::')) {
    throw invalidParams('taskKey 必须是 <项目>::<任务目录>')
  }
  const index = taskKey.indexOf('::')
  return { projectId: taskKey.slice(0, index), relativeDir: taskKey.slice(index + 2) }
}

function taskUidFromContent(content) {
  if (!content) return null
  try {
    const value = JSON.parse(content)
    const uid = typeof value?.uid === 'string' ? value.uid.trim() : ''
    if (uid) return uid
    const id = typeof value?.id === 'string' ? value.id.trim() : ''
    return id || null
  } catch {
    return null
  }
}

function toTaskDto(project, relativeDir, task, extra = {}) {
  return {
    taskKey: normalizeTaskKey(project.id, relativeDir),
    projectId: project.id,
    projectName: project.name,
    projectPath: project.path,
    relativeDir,
    taskId: task?.id ?? null,
    uid: task?.uid ?? null,
    title: task?.title ?? relativeDir,
    status: task?.status ?? 'unknown',
    assignee: task?.assignee ?? null,
    priority: task?.priority ?? 'P2',
    taskType: task?.task_type ?? null,
    workType: task?.work_type ?? null,
    meta: task?.meta ?? {},
    archived: Boolean(extra.archived),
    ...extra,
  }
}

/**
 * 插件可用的任务读写 facade。所有写操作都复用 actions.js / metadata.js，
 * 插件进程不直接接触 SQLite 或 task.py。
 */
export function createTaskService({
  repositories = [],
  db,
  boardProvider = () => null,
  actions = { createTask, assignTask },
  metadata = { setManualStage },
  now = () => new Date(),
} = {}) {
  function findRepository(repositoryId) {
    const project = repositories.find(
      (candidate) => candidate.id === repositoryId || candidate.name === repositoryId,
    )
    if (!project) {
      throw appError(ERROR_CODES.NOT_FOUND, `仓库不在白名单中: ${repositoryId}`)
    }
    return project
  }

  function boardStageMap() {
    const board = boardProvider()
    const map = new Map()
    for (const task of board?.tasks ?? []) {
      map.set(`${task.projectId}::${task.relativeDir}`, {
        derivedStage: task.derivedStage,
        manualStage: task.manualStage,
        blocked: task.execution?.isBlocked === true,
        dorMissingCount: task.execution?.risk?.dorMissingCount ?? 0,
      })
    }
    return map
  }

  function readTask(project, relativeDir) {
    const full = taskDirectory(project.path, relativeDir)
    const taskJson = path.join(full, 'task.json')
    if (!fs.existsSync(taskJson)) {
      throw appError(ERROR_CODES.NOT_FOUND, `任务不存在: ${relativeDir}`)
    }
    return { full, task: readJson(taskJson) }
  }

  async function create(params = {}) {
    const project = findRepository(params.repositoryId)
    const title = params.title
    const description = params.description
    const created = await actions.createTask(
      {
        repositoryId: project.id,
        title,
        description,
        assignee: params.assignee,
        priority: params.priority ?? 'P2',
        slug: params.slug,
        taskType: params.taskType,
        workType: params.workType,
        packageName: params.packageName,
        // 平台任务落到本地时要指定基线分支；子任务要挂到父任务目录下。
        baseBranch: params.baseBranch,
        parentDir: params.parentDir,
      },
      { listRepositories: () => repositories },
    )
    const slug = String(params.slug || '').trim()
    const directory = slug ? `${datePrefix(now())}-${slug}` : null
    const relativeDir = directory ?? newestTaskDirectory(project, now())
    const full = taskDirectory(project.path, relativeDir)

    if (params.prd) {
      writeTextAtomic(path.join(full, 'prd.md'), String(params.prd))
    }
    if (params.extraFiles && typeof params.extraFiles === 'object') {
      for (const [name, content] of Object.entries(params.extraFiles)) {
        const target = path.resolve(full, String(name))
        const relative = path.relative(full, target)
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
          throw appError(ERROR_CODES.TASK_REJECTED, `附加文件路径越界: ${name}`)
        }
        writeTextAtomic(target, String(content ?? ''))
      }
    }
    const meta = params.meta && typeof params.meta === 'object' ? { ...params.meta } : {}
    if ((params.taskType || params.workType) && !meta.label_source) {
      meta.label_source = 'user-explicit'
    }
    if (Object.keys(meta).length > 0) {
      mergeMeta(full, meta)
    }

    const task = readJson(path.join(full, 'task.json')) || {}
    return actions.createTaskResult ? created : toTaskDto(project, relativeDir, task)
  }

  function newestTaskDirectory(project, at) {
    const prefix = datePrefix(at)
    const tasksRoot = path.join(project.path, '.trellis', 'tasks')
    const entries = fs.existsSync(tasksRoot)
      ? fs.readdirSync(tasksRoot, { withFileTypes: true })
      : []
    const candidates = entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(`${prefix}-`))
      .map((entry) => ({
        name: entry.name,
        mtime: fs.statSync(path.join(tasksRoot, entry.name)).mtimeMs,
      }))
      .sort((left, right) => right.mtime - left.mtime)
    if (!candidates.length) {
      throw appError(ERROR_CODES.TASK_REJECTED, '任务创建后未找到任务目录')
    }
    return candidates[0].name
  }

  function mergeMeta(full, meta) {
    const taskJson = path.join(full, 'task.json')
    const task = readJson(taskJson)
    if (!task) throw appError(ERROR_CODES.TASK_REJECTED, '任务创建后 task.json 不可读')
    task.meta = { ...(task.meta || {}), ...meta }
    writeJsonAtomic(taskJson, task)
    return task.meta
  }

  /**
   * 受控合并 task.json.meta。WitOps 的平台身份字段一旦写入就不能被另一条记录覆盖，
   * 其它关联元数据允许增量更新（例如 linkPending -> linked）。
   */
  function updateMeta(params = {}) {
    const split = params.taskKey ? splitTaskKey(params.taskKey) : null
    const project = findRepository(params.repositoryId || split?.projectId)
    const relativeDir = params.relativeDir || split?.relativeDir
    if (!relativeDir) throw invalidParams('updateMeta 缺少 relativeDir 或 taskKey')
    const { full, task } = readTask(project, relativeDir)
    if (!task || typeof task !== 'object' || Array.isArray(task)) {
      throw appError(ERROR_CODES.TASK_REJECTED, 'task.json 不可读')
    }
    const patch =
      params.meta && typeof params.meta === 'object' && !Array.isArray(params.meta)
        ? params.meta
        : null
    if (!patch) throw invalidParams('updateMeta 缺少 meta 对象')

    const previousMeta = task.meta && typeof task.meta === 'object' ? task.meta : {}
    const nextMeta = { ...previousMeta }
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'witops') continue
      if (!ALLOWED_META_KEYS.has(key)) {
        throw appError(
          ERROR_CODES.TASK_REJECTED,
          `meta.${key} 不允许插件写入（允许：${[...ALLOWED_META_KEYS, 'witops'].join('、')}）`,
        )
      }
      if (key === 'external') assertExternalMeta(value)
      nextMeta[key] = value
    }
    if (patch.witops === null) {
      delete nextMeta.witops
    } else if (patch.witops !== undefined) {
      if (!patch.witops || typeof patch.witops !== 'object' || Array.isArray(patch.witops)) {
        throw invalidParams('meta.witops 必须是对象或 null')
      }
      const previousWitops =
        previousMeta.witops &&
        typeof previousMeta.witops === 'object' &&
        !Array.isArray(previousMeta.witops)
          ? previousMeta.witops
          : {}
      for (const key of ['type', 'businessId', 'code', 'storyId', 'storyCode']) {
        const before = previousWitops[key]
        const after = patch.witops[key]
        if (
          before !== undefined &&
          before !== null &&
          String(before) !== '' &&
          after !== undefined &&
          (after === null || String(after) === '' || String(before) !== String(after))
        ) {
          throw appError(ERROR_CODES.TASK_REJECTED, `meta.witops.${key} 与现有平台关联冲突`)
        }
      }
      nextMeta.witops = { ...previousWitops, ...patch.witops }
    }

    task.meta = nextMeta
    writeJsonAtomic(path.join(full, 'task.json'), task)
    return {
      ...get({ repositoryId: project.id, relativeDir }),
      previousMeta,
    }
  }

  async function assign(params = {}) {
    const project = findRepository(params.repositoryId)
    const relativeDir = params.relativeDir || splitTaskKey(params.taskKey).relativeDir
    const before = get({ repositoryId: project.id, relativeDir })
    await actions.assignTask(
      {
        repositoryId: project.id,
        taskDir: path.join('.trellis', 'tasks', relativeDir),
        assignee: params.assignee,
      },
      { listRepositories: () => repositories },
    )
    if (params.meta && typeof params.meta === 'object') {
      mergeMeta(taskDirectory(project.path, relativeDir), params.meta)
    }
    return {
      ...get({ repositoryId: project.id, relativeDir }),
      previousAssignee: before.assignee ?? null,
    }
  }

  function setStage(params = {}) {
    const project = findRepository(params.repositoryId)
    const relativeDir = params.relativeDir || splitTaskKey(params.taskKey).relativeDir
    readTask(project, relativeDir)
    const previous = getManualRecord(project.id, relativeDir, db)
    const record = metadata.setManualStage(project.id, relativeDir, params.stage, db)
    return {
      ...record,
      taskKey: normalizeTaskKey(project.id, relativeDir),
      previousStage: previous?.stage ?? null,
    }
  }

  function get(params = {}) {
    const split = params.taskKey ? splitTaskKey(params.taskKey) : null
    const project = findRepository(params.repositoryId || split?.projectId)
    const relativeDir = params.relativeDir || split.relativeDir
    const full = taskDirectory(project.path, relativeDir)
    const taskJson = path.join(full, 'task.json')
    if (!fs.existsSync(taskJson)) {
      throw appError(ERROR_CODES.NOT_FOUND, `任务不存在: ${relativeDir}`)
    }
    const task = readJson(taskJson) || {}
    const stage = boardStageMap().get(normalizeTaskKey(project.id, relativeDir)) || {}
    return toTaskDto(project, relativeDir, task, {
      stage: stage.derivedStage ?? task.status ?? null,
      manualStage: stage.manualStage ?? null,
      archived: task.archived === true || relativeDir.startsWith('archive/'),
      blocked: stage.blocked === true || task.status === 'blocked',
      dorMissingCount: Math.max(stage.dorMissingCount || 0, fileDorGapCount(full, task)),
      files: listFiles(full),
    })
  }

  function setPlan(params = {}) {
    const split = params.taskKey ? splitTaskKey(params.taskKey) : null
    const project = findRepository(params.repositoryId || split?.projectId)
    const relativeDir = params.relativeDir || split?.relativeDir
    if (!relativeDir) throw invalidParams('setPlan 缺少 relativeDir 或 taskKey')
    const { task } = readTask(project, relativeDir)
    const executionId = String(task.id || '').trim() || path.basename(relativeDir)
    const executionTaskKey = `${project.id}::${executionId}`
    const store = createExecutionStore({ db })
    const result = store.updatePlan(
      executionTaskKey,
      { dueDate: params.dueDate },
      params.actor ?? null,
    )
    return {
      taskKey: normalizeTaskKey(project.id, relativeDir),
      executionTaskKey,
      changed: result.changed,
      dueDate: result.plan?.dueDate ?? null,
      plan: result.plan ?? null,
    }
  }

  function taskDirectories(tasksRoot, includeArchived) {
    const directories = []
    const walk = (root, prefix, depth) => {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const relativeDir = prefix ? `${prefix}/${entry.name}` : entry.name
        const full = path.join(root, entry.name)
        if (fs.existsSync(path.join(full, 'task.json'))) {
          directories.push({ relativeDir, full })
          continue
        }
        if (!includeArchived || depth >= 3) continue
        if (entry.name === 'archive' || prefix === 'archive' || prefix.startsWith('archive/')) {
          walk(full, relativeDir, depth + 1)
        }
      }
    }
    walk(tasksRoot, '', 0)
    return directories
  }

  function listFiles(full) {
    try {
      return fs.readdirSync(full).filter((name) => !name.endsWith('.tmp'))
    } catch {
      return []
    }
  }

  function list(params = {}) {
    const scopeAll = params.scope === 'all'
    if (!params.repositoryId && !scopeAll) {
      throw invalidParams('task/list 缺少 repositoryId；跨仓库必须显式传 scope: "all"')
    }
    const projects = params.repositoryId ? [findRepository(params.repositoryId)] : repositories
    const stageMap = boardStageMap()
    const results = []
    for (const project of projects) {
      const tasksRoot = path.join(project.path, '.trellis', 'tasks')
      if (!fs.existsSync(tasksRoot)) continue
      for (const entry of taskDirectories(tasksRoot, params.includeArchived === true)) {
        const taskJson = path.join(entry.full, 'task.json')
        const task = readJson(taskJson)
        if (!task) continue
        if (params.status && task.status !== params.status) continue
        if (params.assignee && task.assignee !== params.assignee) continue
        if (params.agent && task.meta?.agent !== params.agent) continue
        const archived = entry.relativeDir.startsWith('archive/')
        if (!params.includeArchived && (archived || task.archived === true)) continue
        const key = normalizeTaskKey(project.id, entry.relativeDir)
        const stage = stageMap.get(key) || {}
        results.push(
          toTaskDto(project, entry.relativeDir, task, {
            stage: stage.derivedStage ?? task.status ?? null,
            manualStage: stage.manualStage ?? null,
            archived,
          }),
        )
        if (results.length >= MAX_TASKS_PER_LIST) return results
      }
    }
    return results.sort((left, right) => left.taskKey.localeCompare(right.taskKey))
  }

  function getByTaskKey(taskKey) {
    const { projectId, relativeDir } = splitTaskKey(taskKey)
    return get({ repositoryId: projectId, relativeDir })
  }

  function search(params = {}) {
    const project = findRepository(params.repositoryId)
    const includeArchived = params.includeArchived === true
    const query = String(params.query ?? '').trim()
    const limit = Math.min(Math.max(Number(params.limit) || 200, 1), MAX_TASKS_PER_LIST)
    const empty = { items: [], total: 0, truncated: false }
    if (!db) return empty

    const like = `%${query.replace(/[\\%_]/g, '\\$&')}%`
    let rows = []
    try {
      rows = db
        .prepare(
          `SELECT task_space_id, project_id, task_key, execution_task_key, relative_dir,
                  title, archived, derived_stage, assignee_dev_id, last_activity_at
           FROM sync_task_index
           WHERE project_id = ?
             AND (? = 1 OR archived = 0)
             AND (title LIKE ? ESCAPE '\\' OR task_key LIKE ? ESCAPE '\\' OR search_text LIKE ? ESCAPE '\\')
           ORDER BY last_activity_at DESC
           LIMIT ?`,
        )
        .all(project.id, includeArchived ? 1 : 0, like, like, like, limit * 4)
    } catch {
      rows = []
    }

    if (!rows.length) {
      const fallback = list({ repositoryId: project.id, includeArchived }).filter((task) => {
        if (!query) return true
        const needle = query.toLowerCase()
        return [task.title, task.relativeDir, task.taskKey].some((value) =>
          String(value ?? '')
            .toLowerCase()
            .includes(needle),
        )
      })
      const items = fallback.slice(0, limit).map((task) => ({
        taskUid: task.uid || task.taskId || task.relativeDir,
        taskKey: task.taskKey,
        projectId: task.projectId,
        relativeDir: task.relativeDir,
        title: task.title,
        status: task.status,
        assignee: task.assignee,
        archived: Boolean(task.archived),
      }))
      return { items, total: fallback.length, truncated: fallback.length > items.length }
    }

    const seen = new Set()
    const items = []
    for (const row of rows) {
      if (seen.has(row.task_key)) continue
      seen.add(row.task_key)
      const relativePath = `${row.relative_dir}/task.json`
      let content = null
      try {
        content = row.archived
          ? (db
              .prepare(
                `SELECT content_text FROM sync_archive_file
                 WHERE task_space_id = ? AND relative_path = ? LIMIT 1`,
              )
              .get(row.task_space_id, relativePath)?.content_text ?? null)
          : (db
              .prepare(
                `SELECT content_text FROM sync_task_space_file
                 WHERE task_space_id = ? AND relative_path = ? AND deleted = 0 LIMIT 1`,
              )
              .get(row.task_space_id, relativePath)?.content_text ?? null)
      } catch {
        content = null
      }
      const executionKey = String(row.execution_task_key || '')
      const separator = executionKey.lastIndexOf('::')
      const fallbackUid = separator >= 0 ? executionKey.slice(separator + 2) : row.task_key
      items.push({
        taskUid: taskUidFromContent(content) || fallbackUid,
        taskKey: row.task_key,
        projectId: row.project_id,
        relativeDir: row.relative_dir,
        title: row.title,
        status: row.derived_stage || 'unknown',
        assignee: row.assignee_dev_id || null,
        archived: Boolean(row.archived),
      })
      if (items.length >= limit) break
    }
    return { items, total: items.length, truncated: rows.length > items.length }
  }

  function activeOnly(task) {
    return ACTIVE_STATUSES.has(task.status)
  }

  return {
    create,
    setPlan,
    assign,
    setStage,
    updateMeta,
    get,
    list,
    search,
    getByTaskKey,
    activeOnly,
    splitTaskKey,
    normalizeTaskKey,
  }
}
