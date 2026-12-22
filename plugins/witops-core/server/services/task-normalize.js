/** 平台任务/需求列表的纯归一化层，供工作台与 Agent API 共用。 */
import { resolveRequirement } from './mapper.js'
import { calendarDate, numberOrNull, pick, text } from './util.js'

const KIND_BY_TYPE = {
  0: { kind: 'workOrder', label: '工单' },
  1: { kind: 'release', label: '发版单' },
  2: { kind: 'bug', label: '缺陷' },
  3: { kind: 'requirement', label: '需求' },
  4: { kind: 'task', label: '任务' },
}

/** 与平台 sourceStatus / tasksStatus 一致，顺序即"未完成优先"的语义顺序。 */
const STATUS_BY_CODE = {
  0: '草稿中',
  1: '待处理',
  2: '已完成',
  3: '进行中',
  4: '已取消',
  97: '待提交',
  99: '已关闭',
}

const PRIORITY_BY_CODE = { 1: 'P0', 2: 'P1', 3: 'P2', 4: 'P3' }

/** 平台分页接口既可能返回数组，也可能包一层 records/list/rows。 */
export function rowsOf(payload) {
  if (Array.isArray(payload)) return payload
  const rows = pick(payload, 'records', 'list', 'rows', 'items', 'children')
  if (Array.isArray(rows)) return rows
  return []
}

/** 状态看板口径：按状态分列返回 [{ status, statusName, taskResps }]。 */
function isStatusBoard(payload) {
  const columns = rowsOf(payload)
  return columns.some((column) => Array.isArray(column?.taskResps))
}

function flattenStatusBoard(payload) {
  const rows = []
  for (const column of rowsOf(payload)) {
    const tasks = Array.isArray(column?.taskResps) ? column.taskResps : []
    for (const task of tasks) {
      rows.push({
        ...task,
        __columnStatus: column?.status ?? task?.__columnStatus,
        __columnName: column?.statusName ?? task?.__columnName,
      })
    }
  }
  return rows
}

export function kindOf(type) {
  return KIND_BY_TYPE[type] ?? { kind: 'task', label: `类型 ${type}` }
}

function statusOf(row) {
  const code = numberOrNull(
    pick(row, 'sourceStatus', 'tasksStatus', 'taskStatus', 'status', '__columnStatus'),
  )
  const label = text(
    pick(
      row,
      'sourceStatusName',
      'tasksStatusName',
      'taskStatusName',
      'statusName',
      '__columnName',
    ),
  )
  return {
    code,
    label: label || (code === null ? '' : STATUS_BY_CODE[code] || String(code)),
  }
}

function priorityOf(row) {
  const code = numberOrNull(
    pick(row, 'priorityDicConfigCode', 'priorityCode', 'priorityDicConfigCodes'),
  )
  const label = text(pick(row, 'priorityName', 'priorityDicConfigName'))
  return {
    code,
    label: label || (code === null ? '' : PRIORITY_BY_CODE[code] || ''),
  }
}

/**
 * 列表行 → 面板行。字段来源是 weint-witops-web 的 use（nodeTask/page、task/task/page、
 * task/childTask 三个接口的字段名不完全一致），所以全部走 pick 兜底。
 */
export function normalizeTask(row, extra = {}) {
  const type = numberOrNull(pick(row, 'type', 'nodeTaskType')) ?? 4
  const id = text(pick(row, 'businessId', 'sourceId', 'id'))
  const status = statusOf(row)
  const priority = priorityOf(row)
  const requirement = resolveRequirement(row)
  const kind = kindOf(type)
  return {
    id,
    businessId: id,
    sourceId: text(pick(row, 'sourceId', 'businessId', 'id')) || id,
    type,
    kind: kind.kind,
    kindLabel: kind.label,
    typeName: text(pick(row, 'typeName')) || kind.label,
    code: text(pick(row, 'code', 'businessCode', 'taskCode')),
    name: text(pick(row, 'name', 'title', 'taskName')),
    statusCode: status.code,
    status: status.label,
    priorityCode: priority.code,
    priority: priority.label,
    assignee: text(pick(row, 'assignedToUserName', 'assigneeName', 'assignedToName')),
    assigneeId: text(pick(row, 'assignedToUserId', 'assigneeId')),
    startDate: calendarDate(pick(row, 'expectStartTime', 'startTime', 'planStartTime')),
    dueDate: calendarDate(
      pick(
        row,
        'expectCompleteTime',
        'expectFinishTime',
        'expectEndTime',
        'deadline',
        'planEndTime',
      ),
    ),
    testStart: calendarDate(pick(row, 'expectTestStart')),
    testComplete: calendarDate(pick(row, 'expectTestComplete')),
    onlineDate: calendarDate(pick(row, 'expectOnline')),
    category: text(pick(row, 'taskCategoryName', 'categoryDicConfigName', 'category')),
    module: text(pick(row, 'projectModuleName', 'moduleName')),
    iteration: text(pick(row, 'iterationName', 'sprintName')),
    product: text(pick(row, 'productAbbreviation', 'productName')),
    projectId: text(pick(row, 'projectId', 'projectProductId')),
    storyId: requirement ? requirement.id : null,
    storyCode: requirement ? requirement.code : null,
    storyName: requirement && requirement.name ? requirement.name : null,
    createdAt: text(pick(row, 'createTime', 'createdAt')),
    mentionTime: text(pick(row, 'mentionTime')),
    ...extra,
  }
}

/**
 * 平台列表 → 面板行。`flatten: true` 会把 childTask 那种嵌套 children 拍平并带 level。
 */
export function normalizeTasks(payload, { flatten = false, extra = {} } = {}) {
  const source = isStatusBoard(payload) ? flattenStatusBoard(payload) : rowsOf(payload)
  const items = []
  const seen = new Set()

  const push = (row, level) => {
    const item = normalizeTask(row, { ...extra, level })
    if (!item.id) return
    const key = `${item.type}:${item.id}`
    if (seen.has(key)) return
    seen.add(key)
    items.push(item)
  }

  const walk = (rows, level) => {
    for (const row of rows) {
      push(row, level)
      const children = Array.isArray(row?.children) ? row.children : []
      if (flatten && children.length) walk(children, level + 1)
    }
  }

  walk(source, 0)
  return items
}
