export const SUCCESS_CODE = 20000
export const AUTH_EXPIRED_CODE = 40300

const DEFAULT_PATHS = {
  login: '/api/sysUser/login',
  findUser: '/api/sysUser/findUser',
  taskPage: '/nodeTask/page',
  storyPage: '/story/page',
  taskDetail: '/task/detail',
  nodeTaskDetail: '/nodeTask/detail',
  childTask: '/task/childTask',
  storyDetail: '/story/detail',
  taskSave: '/task/save',
  bugSave: '/bug/save',
  treeChild: '/task/removeAllSiblings',
  workHourList: '/workHourExamine/taskWorkHourList',
  dictionary: '/api/sysDicConfig/getListByKey',
  storyUpdate: '/story/update',
  taskUpdate: '/task/update',
  projectByMaster: '/project/findByMaster',
  projectByParticipant: '/project/findByParticipant',
  projectList: '/project/list',
  projectUserRole: '/projectUserRole/userRole',
  projectTaskPage: '/task/task/page',
  statusBulletin: '/bulletin/statusBulletin',
  userPage: '/api/sysUser/page',
  iterationList: '/iteration/list',
  projectModuleList: '/projectModule/listModule',
  systemConfigQuery: '/systemConfig/query',
}

export class ApiError extends Error {
  constructor(message, { code = null, status = null, detail = null, uncertain = false } = {}) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.detail = detail
    this.uncertain = uncertain
  }

  get authExpired() {
    return this.code === AUTH_EXPIRED_CODE || this.status === 401 || this.status === 403
  }
}

function joinPath(...parts) {
  const joined = parts
    .filter((part) => part !== null && part !== undefined && String(part) !== '')
    .map((part) => String(part))
    .join('/')
  return `/${joined.replace(/^\/+/, '').replace(/\/{2,}/g, '/')}`
}

export function resolvePaths(config = {}) {
  const gateway = config.gatewayPrefix ?? '/appgw'
  const taskService = config.taskServicePrefix ?? '/weint-witops-service'
  const adminService = config.adminServicePrefix ?? '/system-mng'
  const commonFlowService = config.commonFlowServicePrefix ?? '/common-flow-service'
  const paths = config.paths ?? {}
  return {
    login: joinPath(gateway, adminService, paths.login ?? DEFAULT_PATHS.login),
    findUser: joinPath(gateway, adminService, paths.findUser ?? DEFAULT_PATHS.findUser),
    taskPage: joinPath(gateway, taskService, paths.taskPage ?? DEFAULT_PATHS.taskPage),
    storyPage: joinPath(gateway, taskService, paths.storyPage ?? DEFAULT_PATHS.storyPage),
    taskDetail: joinPath(gateway, taskService, paths.taskDetail ?? DEFAULT_PATHS.taskDetail),
    nodeTaskDetail: joinPath(
      gateway,
      taskService,
      paths.nodeTaskDetail ?? DEFAULT_PATHS.nodeTaskDetail,
    ),
    childTask: joinPath(gateway, taskService, paths.childTask ?? DEFAULT_PATHS.childTask),
    storyDetail: joinPath(gateway, taskService, paths.storyDetail ?? DEFAULT_PATHS.storyDetail),
    taskSave: joinPath(gateway, taskService, paths.taskSave ?? DEFAULT_PATHS.taskSave),
    bugSave: joinPath(gateway, taskService, paths.bugSave ?? DEFAULT_PATHS.bugSave),
    treeChild: joinPath(gateway, taskService, paths.treeChild ?? DEFAULT_PATHS.treeChild),
    workHourList: joinPath(gateway, taskService, paths.workHourList ?? DEFAULT_PATHS.workHourList),
    dictionary: joinPath(gateway, adminService, paths.dictionary ?? DEFAULT_PATHS.dictionary),
    storyUpdate: joinPath(gateway, taskService, paths.storyUpdate ?? DEFAULT_PATHS.storyUpdate),
    taskUpdate: joinPath(gateway, taskService, paths.taskUpdate ?? DEFAULT_PATHS.taskUpdate),
    projectByMaster: joinPath(
      gateway,
      taskService,
      paths.projectByMaster ?? DEFAULT_PATHS.projectByMaster,
    ),
    projectByParticipant: joinPath(
      gateway,
      taskService,
      paths.projectByParticipant ?? DEFAULT_PATHS.projectByParticipant,
    ),
    projectList: joinPath(gateway, taskService, paths.projectList ?? DEFAULT_PATHS.projectList),
    projectUserRole: joinPath(
      gateway,
      taskService,
      paths.projectUserRole ?? DEFAULT_PATHS.projectUserRole,
    ),
    projectTaskPage: joinPath(
      gateway,
      taskService,
      paths.projectTaskPage ?? DEFAULT_PATHS.projectTaskPage,
    ),
    statusBulletin: joinPath(
      gateway,
      taskService,
      paths.statusBulletin ?? DEFAULT_PATHS.statusBulletin,
    ),
    userPage: joinPath(gateway, adminService, paths.userPage ?? DEFAULT_PATHS.userPage),
    iterationList: joinPath(
      gateway,
      taskService,
      paths.iterationList ?? DEFAULT_PATHS.iterationList,
    ),
    projectModuleList: joinPath(
      gateway,
      taskService,
      paths.projectModuleList ?? DEFAULT_PATHS.projectModuleList,
    ),
    systemConfigQuery: joinPath(
      gateway,
      taskService,
      paths.systemConfigQuery ?? DEFAULT_PATHS.systemConfigQuery,
    ),
    flowDefinitions: joinPath(
      gateway,
      commonFlowService,
      paths.flowDefinitions ?? '/openapi/flowDef/findProcessDefinitions',
    ),
    startFlow: joinPath(
      gateway,
      commonFlowService,
      paths.startFlow ?? '/api/flowDef/startProcessInstanceById',
    ),
  }
}

function buildUrl(baseUrl, routePath) {
  try {
    return new URL(`${baseUrl}${routePath}`)
  } catch {
    throw new ApiError(`witops-core baseUrl 不是合法地址: ${baseUrl}`)
  }
}

export function createWitopsClient(
  config = {},
  {
    fetchImpl = globalThis.fetch,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = () => Date.now(),
  } = {},
) {
  const baseUrl = String(config.baseUrl || '').replace(/\/+$/, '')
  const paths = resolvePaths(config)
  const retries = Math.max(0, Number(config.retries ?? 2))
  const backoffMs = Math.max(1, Number(config.retryBackoffMs ?? 300))
  const minIntervalMs = Math.max(0, Number(config.requestIntervalMs ?? 200))
  const timeoutMs = Math.max(1000, Number(config.timeoutMs ?? 20_000))
  const platform = config.platform ?? 'MOM_WEB'
  const platformPath = config.path ?? '/weint-witops-web/dashboard/mine'
  let lastRequestAt = 0

  async function throttle() {
    if (!minIntervalMs) return
    const elapsed = now() - lastRequestAt
    if (elapsed < minIntervalMs) await sleep(minIntervalMs - elapsed)
    lastRequestAt = now()
  }

  async function request(
    routePath,
    { method = 'POST', body, query, token = '', headers = {}, retry = true } = {},
  ) {
    if (!baseUrl) throw new ApiError('witops-core 缺少 baseUrl 配置')
    const url = buildUrl(baseUrl, routePath)
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
    }
    let lastError = null
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      await throttle()
      try {
        const requestHeaders = { accept: 'application/json' }
        if (body !== undefined) requestHeaders['content-type'] = 'application/json'
        if (token) requestHeaders['Weareint-Token'] = token
        if (platform) requestHeaders['Weareint-Platform'] = platform
        if (platformPath) requestHeaders['Weareint-Path'] = platformPath
        Object.assign(requestHeaders, headers)
        const response = await fetchImpl(url, {
          method,
          headers: requestHeaders,
          body: body === undefined ? undefined : JSON.stringify(body ?? {}),
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (response.status >= 500) {
          throw new ApiError(`平台返回 HTTP ${response.status}`, {
            status: response.status,
            uncertain: true,
          })
        }
        const text = await response.text()
        let payload
        try {
          payload = JSON.parse(text)
        } catch {
          throw new ApiError(`平台返回非 JSON 内容: ${text.slice(0, 120)}`, {
            status: response.status,
            uncertain: true,
          })
        }
        if (payload?.code !== SUCCESS_CODE) {
          throw new ApiError(payload?.msg || payload?.message || `平台业务码 ${payload?.code}`, {
            code: payload?.code ?? null,
            status: response.status,
            detail: payload?.data ?? null,
          })
        }
        return payload.data
      } catch (error) {
        lastError =
          error instanceof ApiError
            ? error
            : new ApiError(error?.message || '平台请求失败', {
                detail: String(error),
                uncertain: true,
              })
        const retryable =
          retry &&
          (!(lastError instanceof ApiError) || lastError.status >= 500 || lastError.code === null)
        if (!retryable || attempt === retries || lastError.authExpired) break
        await sleep(backoffMs * 2 ** attempt)
      }
    }
    throw lastError
  }

  return {
    paths,
    post: (routePath, body, options) => request(routePath, { ...options, method: 'POST', body }),
    get: (routePath, query, options) => request(routePath, { ...options, method: 'GET', query }),
    login: (account, password) =>
      request(paths.login, { method: 'POST', body: { account, password } }),
    findUser: (options) => request(paths.findUser, { method: 'GET', ...options }),
    page: (params, options) =>
      request(paths.taskPage, { ...options, method: 'POST', body: params }),
    storyPage: (params, options) =>
      request(paths.storyPage, { ...options, method: 'POST', body: params }),
    detail: (params, options) =>
      request(paths.taskDetail, { ...options, method: 'POST', body: params }),
    // 统一详情：需求/任务/缺陷/工单都走 nodeTask/detail，返回 nextTaskDetail。
    nodeTaskDetail: (params, options) =>
      request(paths.nodeTaskDetail, { ...options, method: 'POST', body: params }),
    // 已拆分的直接子任务（需求详情页「子任务」用的就是这个接口）。
    childTask: (params, options) =>
      request(paths.childTask, { ...options, method: 'POST', body: params }),
    story: (params, options) =>
      request(paths.storyDetail, { ...options, method: 'POST', body: params }),
    storyByCode: (code, options) => {
      const match = /^R?(\d+)$/i.exec(String(code || '').trim())
      if (!match) throw new ApiError(`需求号格式无效: ${code}`)
      return request(paths.storyDetail, {
        ...options,
        method: 'POST',
        body: { id: Number(match[1]), type: 3 },
      })
    },
    taskSave: (params, options) =>
      request(paths.taskSave, { ...options, retry: false, method: 'POST', body: params }),
    bugSave: (params, options) =>
      request(paths.bugSave, { ...options, retry: false, method: 'POST', body: params }),
    tree: (params, options) =>
      request(paths.treeChild, { ...options, method: 'POST', body: params }),
    workHours: (params, options) =>
      request(paths.workHourList, { ...options, method: 'POST', body: params }),
    dictionary: (params, options) =>
      request(paths.dictionary, { ...options, method: 'POST', body: params }),
    storyUpdate: (params, options) =>
      request(paths.storyUpdate, { ...options, method: 'POST', body: params }),
    taskUpdate: (params, options) =>
      request(paths.taskUpdate, { ...options, method: 'POST', body: params }),
    projectByMaster: (params, options) =>
      request(paths.projectByMaster, { ...options, method: 'POST', body: params }),
    projectByParticipant: (params, options) =>
      request(paths.projectByParticipant, { ...options, method: 'POST', body: params }),
    projects: (params, options) =>
      request(paths.projectList, { ...options, method: 'POST', body: params }),
    projectUserRole: (params, options) =>
      request(paths.projectUserRole, { ...options, method: 'POST', body: params }),
    projectTaskPage: (params, options) =>
      request(paths.projectTaskPage, { ...options, method: 'POST', body: params }),
    // 任务看板：一次返回按状态分组的全部任务（witops-web statusDashboard/4 用的就是这个）。
    statusBulletin: (params, options) =>
      request(paths.statusBulletin, { ...options, method: 'POST', body: params }),
    // 负责人下拉：面板的「负责人」筛选需要真实用户名，列表里的 assignedToUserName 只覆盖已出现的人。
    userPage: (params, options) =>
      request(paths.userPage, { ...options, method: 'POST', body: params }),
    iterations: (params, options) =>
      request(paths.iterationList, { ...options, method: 'POST', body: params }),
    projectModules: (params, options) =>
      request(paths.projectModuleList, { ...options, method: 'POST', body: params }),
    systemConfig: (params, options) =>
      request(paths.systemConfigQuery, { ...options, method: 'POST', body: params }),
    flowDefinitions: (params = {}, options) =>
      request(paths.flowDefinitions, { ...options, method: 'POST', body: params }),
    startFlow: (params, options) =>
      request(paths.startFlow, { ...options, retry: false, method: 'POST', body: params }),
  }
}
