import http from 'node:http'

export { createTaskRepository } from '@trellis-board/test-support/task-repository.js'

function json(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  })
  response.end(body)
}

export const FIXTURE_PREFIXES = {
  gateway: '/gateway',
  taskService: '/task-service',
  adminService: '/admin-service',
}

export const SAMPLE_DETAIL = {
  businessId: '10001',
  code: 'T10001',
  name: '列表页重构',
  type: 4,
  status: 3,
  priority: 2,
  categoryDicConfigCode: 2,
  categoryDicConfigName: '前端开发',
  developerName: 'bob',
  assignedToUserId: 900,
  storyId: 3001,
  parentType: 'STORY',
  parentId: 3001,
  parentCode: 'R3001',
  parentName: '需求 A',
  parentTypeName: '需求',
  mentionTime: '2026-11-01 08:00:00',
  productAbbreviation: '示例产品',
  projectModuleName: '看板',
  iterationName: '迭代 7',
  storyName: '需求 A',
  expectHour: 12,
  expectCompleteTime: '2026-11-20 18:00:00',
  createTime: '2026-11-01 09:30:00',
  description: [
    '<h2>背景</h2>',
    '<p>需要<strong>重构</strong>列表页，参考<a href="https://example.test/doc" target="_blank">文档</a>。</p>',
    '<ul><li>拆分组件</li><li>补测试</li></ul>',
    '<table style="width:100%"><colgroup><col width="10"></colgroup>',
    '<tr><th>字段</th><th>说明</th></tr><tr><td>status</td><td>1,3</td></tr></table>',
    '<pre><code>npm test</code></pre>',
  ].join(''),
}

export const SAMPLE_REQUIREMENT = {
  businessId: '3001',
  code: 'R3001',
  name: '需求 A',
  type: 3,
  status: 3,
  priority: 2,
  categoryDicConfigName: '产品设计',
  assignedToUserId: 900,
  expectCompleteTime: '2026-11-30 18:00:00',
  description: '<p>需求整体目标</p>',
}

export const SAMPLE_PRODUCT_REQUIREMENT = {
  ...SAMPLE_REQUIREMENT,
  businessId: '3001',
  productId: 1285,
  projectId: null,
  flag: 2,
  projectModuleId: 4365,
  projectModuleName: '需求管理',
  priorityDicConfigCode: 2,
  priorityName: 'P1',
  assignedToUserId: 900,
  assignedToUserName: 'alice',
  expectTestStart: '2026-12-04',
  expectOnline: '2026-12-11',
}

export const SAMPLE_PROJECT_REQUIREMENT = {
  ...SAMPLE_PRODUCT_REQUIREMENT,
  businessId: '3009',
  code: 'R3009',
  name: '项目模式需求',
  productId: null,
  projectId: 77,
  flag: 1,
  projectModuleId: 4401,
  projectModuleName: '项目模块',
  assignedToUserId: 901,
  assignedToUserName: 'bob',
}

export const SAMPLE_BUG = {
  businessId: '40001',
  code: 'B40001',
  name: '登录失败',
  type: 2,
  status: 1,
  priority: 1,
  categoryDicConfigCode: 2,
  categoryDicConfigName: '前端开发',
  assignedToUserId: 900,
  expectCompleteTime: '2026-11-18 18:00:00',
  description: '<p>复现步骤</p>',
}

export const SAMPLE_WORK_ORDER = {
  businessId: '50001',
  code: 'W50001',
  name: '现场工单',
  type: 0,
  status: 1,
  priority: 3,
  assignedToUserId: 900,
  expectCompleteTime: '2026-11-22 18:00:00',
  description: '<p>客户反馈</p>',
}

export const SAMPLE_CHILD = {
  businessId: '10004',
  code: 'T10004',
  name: '需求子任务',
  type: 4,
  status: 1,
  priority: 2,
  assignedToUserId: 900,
  parentType: 'STORY',
  parentId: 3001,
  parentCode: 'R3001',
  parentName: '需求 A',
  description: '<p>子任务内容</p>',
}

const PROJECT_TASKS = [
  {
    businessId: '3001',
    code: 'R3001',
    name: '需求 A',
    type: 3,
    status: 3,
    priorityDicConfigCode: 2,
    assignedToUserName: '张三',
    expectCompleteTime: '2026-11-30 18:00:00',
    projectId: 'p1',
  },
  {
    businessId: '10001',
    code: 'T10001',
    name: '列表页重构',
    type: 4,
    status: 3,
    priorityDicConfigCode: 2,
    assignedToUserName: '李四',
    expectCompleteTime: '2026-11-20 18:00:00',
    projectId: 'p1',
    parentType: 'STORY',
    parentId: 3001,
    parentCode: 'R3001',
    parentName: '需求 A',
  },
  {
    businessId: '40001',
    code: 'B40001',
    name: '登录失败',
    type: 2,
    status: 1,
    priorityDicConfigCode: 1,
    assignedToUserName: '王五',
    expectCompleteTime: '2026-11-18 18:00:00',
    projectId: 'p1',
    parentType: 'STORY',
    parentId: 3001,
    parentCode: 'R3001',
    parentName: '需求 A',
  },
  {
    businessId: '10002',
    code: 'T10002',
    name: '产品二任务',
    type: 4,
    status: 1,
    priorityDicConfigCode: 3,
    assignedToUserName: '李四',
    projectId: 'p2',
  },
  // 产品空间（/task/task/page 只认 productId），用 projectProductId 标记归属。
  {
    businessId: '10003',
    code: 'T10003',
    name: '产品空间任务',
    type: 4,
    status: 3,
    priorityDicConfigCode: 1,
    assignedToUserName: '王五',
    projectProductId: 'p3',
    parentType: 'STORY',
    parentId: 3002,
    parentCode: 'R3002',
    parentName: '产品需求',
  },
]

export async function createWitopsFixture({
  tasks = [SAMPLE_DETAIL, SAMPLE_REQUIREMENT, SAMPLE_BUG, SAMPLE_WORK_ORDER, SAMPLE_CHILD],
  projectTasks = PROJECT_TASKS,
  requirements = [SAMPLE_PRODUCT_REQUIREMENT, SAMPLE_PROJECT_REQUIREMENT],
  flowDefinitions = [
    { id: 901, key: 'process_frvvi6zu', name: '任务流程' },
    { id: 902, key: 'process_sa4syvws', name: '缺陷流程' },
  ],
  moduleTree = [
    {
      id: 4365,
      name: '需求管理',
      children: [{ id: 4402, name: '需求列表' }],
    },
  ],
  accounts = [{ account: 'alice', password: 'secret' }],
  token = 'fixture-token',
  failuresRemaining = 0,
  projectListFails = false,
  saveUnknownRemaining = 0,
  saveBusinessFailuresRemaining = 0,
  flowUnknownRemaining = 0,
  flowBusinessFailuresRemaining = 0,
  detailMissingRemaining = 0,
  detailOverrides = {},
  saveResponseWithoutBusinessId = false,
  expireAuthAfterSave = false,
  expireAuthAfterFlow = false,
  requirementOverrides = {},
} = {}) {
  const state = {
    requests: [],
    issuedTokens: new Set([token]),
    validTokens: new Set([token]),
    failuresRemaining,
    logins: 0,
    detailCalls: 0,
    saveCalls: 0,
    taskSaveCalls: 0,
    bugSaveCalls: 0,
    flowDefinitionCalls: 0,
    flowStartCalls: 0,
    saveUnknownRemaining,
    saveBusinessFailuresRemaining,
    flowUnknownRemaining,
    flowBusinessFailuresRemaining,
    detailMissingRemaining,
  }
  const byKey = new Map(tasks.map((task) => [`${task.type}:${task.businessId}`, task]))
  const requirementsByCode = new Map(
    requirements
      .filter((item) => item?.code)
      .map((item) => [String(item.code).toUpperCase(), item]),
  )
  let tokenSequence = 0
  let savedSequence = 0

  const server = http.createServer(async (request, response) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    await new Promise((resolve) => request.on('end', resolve))
    const raw = Buffer.concat(chunks).toString('utf8')
    const body = raw ? JSON.parse(raw) : {}
    const pathname = new URL(request.url, 'http://fixture').pathname
    state.requests.push({
      url: pathname,
      at: Date.now(),
      token: request.headers['weareint-token'] || null,
      body,
    })

    if (state.failuresRemaining > 0) {
      state.failuresRemaining -= 1
      json(response, 500, { message: 'upstream error' })
      return
    }

    const { gateway, taskService, adminService } = FIXTURE_PREFIXES
    const loginPath = `${gateway}${adminService}/api/sysUser/login`
    const findUserPath = `${gateway}${adminService}/api/sysUser/findUser`
    const pagePath = `${gateway}${taskService}/nodeTask/page`
    const detailPath = `${gateway}${taskService}/task/detail`
    const nodeDetailPath = `${gateway}${taskService}/nodeTask/detail`
    const childPath = `${gateway}${taskService}/task/childTask`
    const storyPath = `${gateway}${taskService}/story/detail`
    const taskSavePath = `${gateway}${taskService}/task/save`
    const bugSavePath = `${gateway}${taskService}/bug/save`
    const storyPagePath = `${gateway}${taskService}/story/page`
    const projectPagePath = `${gateway}${taskService}/task/task/page`
    const projectListPath = `${gateway}${taskService}/project/list`
    const projectModulePath = `${gateway}${taskService}/projectModule/listModule`
    const userPagePath = `${gateway}${adminService}/api/sysUser/page`
    const iterationPath = `${gateway}${taskService}/iteration/list`
    const dictPath = `${gateway}${adminService}/api/sysDicConfig/getListByKey`
    const systemConfigPath = `${gateway}${taskService}/systemConfig/query`
    const flowDefinitionsPath = `${gateway}/common-flow-service/openapi/flowDef/findProcessDefinitions`
    const startFlowPath = `${gateway}/common-flow-service/api/flowDef/startProcessInstanceById`

    if (pathname === loginPath) {
      state.logins += 1
      const matched = accounts.find(
        (item) => item.account === body.account && item.password === body.password,
      )
      if (!matched) {
        json(response, 200, { code: 20001, message: '账号或密码错误' })
        return
      }
      tokenSequence += 1
      const issued = `token-${tokenSequence}`
      state.validTokens.add(issued)
      state.issuedTokens.add(issued)
      json(response, 200, { code: 20000, data: { token: issued, user: { id: 900 } } })
      return
    }

    const valid = state.validTokens.has(request.headers['weareint-token'])
    if (!valid) {
      json(response, 200, { code: 40300, message: '登录状态已过期' })
      return
    }

    if (pathname === findUserPath) {
      json(response, 200, { code: 20000, data: { id: 900, account: 'alice' } })
      return
    }

    if (pathname === pagePath) {
      if (body.categories) {
        json(response, 500, {
          code: 50000,
          error:
            "### Error querying database.  Cause: java.sql.SQLSyntaxErrorException: Unknown column 'business.category' in 'where clause'",
        })
        return
      }
      const wanted = String(body.status ?? '')
        .split(',')
        .map((part) => Number(part.trim()))
      const records = [...byKey.values()]
        .filter((task) =>
          body.type !== undefined && body.type !== null && body.type !== ''
            ? Number(task.type) === Number(body.type)
            : true,
        )
        .filter((task) =>
          wanted.length && wanted.some((code) => Number.isFinite(code))
            ? wanted.includes(Number(task.status))
            : true,
        )
        .filter((task) => (body.code ? String(task.code ?? '').includes(String(body.code)) : true))
        .filter((task) => (body.name ? String(task.name ?? '').includes(String(body.name)) : true))
        .filter((task) =>
          body.priority ? String(task.priority ?? '') === String(body.priority) : true,
        )
        .map((task) => ({
          businessId: task.businessId,
          code: task.code,
          name: task.name,
          type: task.type,
          status: task.status,
          priority: task.priority,
          developerName: task.developerName,
          expectCompleteTime: task.expectCompleteTime,
          parentType: task.parentType,
          parentId: task.parentId,
          parentCode: task.parentCode,
          parentName: task.parentName,
          categoryDicConfigCode: task.categoryDicConfigCode,
          categoryDicConfigName: task.categoryDicConfigName,
        }))
      const current = Number(body.current ?? 1)
      const size = Number(body.size ?? 20)
      const start = (current - 1) * size
      json(response, 200, {
        code: 20000,
        data: {
          records: records.slice(start, start + size),
          total: records.length,
          pages: Math.max(1, Math.ceil(records.length / size)),
          current,
          size,
        },
      })
      return
    }

    if (pathname === nodeDetailPath) {
      state.detailCalls += 1
      if (state.detailMissingRemaining > 0) {
        state.detailMissingRemaining -= 1
        json(response, 200, { code: 20000, data: null })
        return
      }
      const task = byKey.get(`${body.type}:${body.id}`)
      json(response, 200, {
        code: 20000,
        data: task ? { ...task, ...detailOverrides } : null,
      })
      return
    }

    if (pathname === childPath) {
      const parentId = String(body.id ?? '')
      const children = [...byKey.values()]
        .filter((task) => String(task.parentId ?? task.parentStoryId ?? '') === parentId)
        .filter((task) => [0, 2, 4].includes(Number(task.type)))
        .map((task) => ({
          businessId: task.businessId,
          code: task.code,
          name: task.name,
          type: task.type,
          status: task.status,
          assignedToUserName: task.developerName ?? task.assignedToUserName ?? '',
        }))
      json(response, 200, { code: 20000, data: { children } })
      return
    }

    if (pathname === detailPath) {
      state.detailCalls += 1
      const task = byKey.get(`${body.type}:${body.id}`)
      json(response, 200, { code: 20000, data: task ?? null })
      return
    }

    if (pathname === storyPath) {
      const requestedCode = String(body.code || '')
        .trim()
        .toUpperCase()
      const requirement = requestedCode
        ? requirementsByCode.get(requestedCode)
        : [...requirementsByCode.values()].find(
            (item) => String(item.businessId ?? item.id) === String(body.id),
          ) || byKey.get(`3:${body.id}`)
      if (requirement) {
        json(response, 200, {
          code: 20000,
          data: requestedCode
            ? { ...requirement, ...requirementOverrides }
            : {
                ...requirement,
                description: '<p>需求描述</p>',
                ...requirementOverrides,
              },
        })
        return
      }
      json(response, 200, {
        code: 20000,
        data: requestedCode ? null : { description: '<p>需求描述</p>' },
      })
      return
    }

    if (pathname === taskSavePath || pathname === bugSavePath) {
      state.saveCalls += 1
      const isTask = pathname === taskSavePath
      if (isTask) state.taskSaveCalls += 1
      else state.bugSaveCalls += 1
      if (state.saveUnknownRemaining > 0) {
        state.saveUnknownRemaining -= 1
        json(response, 500, { message: 'save result unknown' })
        return
      }
      if (state.saveBusinessFailuresRemaining > 0) {
        state.saveBusinessFailuresRemaining -= 1
        json(response, 200, { code: 40001, message: 'save rejected' })
        return
      }
      savedSequence += 1
      const type = isTask ? 4 : 2
      const prefix = isTask ? 'T' : 'B'
      const sequence = (isTask ? 170000 : 714000) + savedSequence
      const detail = {
        ...body,
        id: 900000 + savedSequence,
        businessId: String(sequence),
        code: `${prefix}${sequence}`,
        type,
        typeName: isTask ? '任务' : '缺陷',
        sourceStatusName: '待处理',
        storyId: body.storyId,
        parentId: body.storyId,
        parentType: 'STORY',
      }
      byKey.set(`${type}:${detail.businessId}`, detail)
      byKey.set(`${type}:${detail.id}`, detail)
      if (expireAuthAfterSave) state.validTokens.clear()
      json(response, 200, {
        code: 20000,
        data: {
          id: detail.id,
          ...(saveResponseWithoutBusinessId
            ? {}
            : { businessId: detail.businessId, code: detail.code }),
          name: detail.name,
        },
      })
      return
    }

    if (pathname === flowDefinitionsPath) {
      state.flowDefinitionCalls += 1
      json(response, 200, { code: 20000, data: flowDefinitions })
      return
    }

    if (pathname === startFlowPath) {
      state.flowStartCalls += 1
      if (state.flowUnknownRemaining > 0) {
        state.flowUnknownRemaining -= 1
        json(response, 500, { message: 'flow result unknown' })
        return
      }
      if (state.flowBusinessFailuresRemaining > 0) {
        state.flowBusinessFailuresRemaining -= 1
        json(response, 200, { code: 40002, message: 'flow rejected' })
        return
      }
      if (expireAuthAfterFlow) state.validTokens.clear()
      json(response, 200, { code: 20000, data: { processInstanceId: `flow-${savedSequence}` } })
      return
    }

    if (pathname === storyPagePath) {
      // 需求表头要的字段（优先级/状态/负责人/截止）都来自这里。
      const records = [
        {
          id: 3001,
          businessId: '3001',
          code: 'R3001',
          name: '需求 A',
          type: 3,
          priorityDicConfigCode: 2,
          priorityName: 'P1',
          status: 3,
          statusName: '进行中',
          assignedToUserId: 901,
          assignedToUserName: 'bob',
          expectCompleteTime: '2026-11-30 18:00:00',
          projectId: 'p1',
        },
      ]
      const type = body.type === undefined ? 3 : Number(body.type)
      const rows = type === 3 ? records : []
      json(response, 200, { code: 20000, data: { records: rows, total: rows.length, pages: 1 } })
      return
    }

    // 空间分类表：type=0 是产品空间，type=2 是项目空间。
    if (pathname === projectListPath) {
      if (projectListFails) {
        json(response, 500, { message: 'project/list unavailable' })
        return
      }
      const rows =
        Number(body.type) === 0
          ? [{ id: 'p3', name: '产品空间一' }]
          : [
              { id: 'p1', name: '项目一' },
              { id: 'p2', name: '项目二' },
            ]
      json(response, 200, { code: 20000, data: rows })
      return
    }

    if (pathname === projectPagePath) {
      const list = (value) =>
        String(value ?? '')
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean)
      const types = list(body.types).map(Number).filter(Number.isFinite)
      const products = list(body.productIds ?? body.productId)
      const projectIds = list(body.projectIds ?? body.projectId)
      const statuses = list(body.sourceStatus).map(Number).filter(Number.isFinite)
      const priorities = list(body.priorityDicConfigCodes)
      const records = projectTasks
        .filter((task) => (types.length ? types.includes(Number(task.type)) : true))
        .filter((task) =>
          products.length
            ? products.includes(String(task.projectProductId ?? ''))
            : projectIds.length
              ? projectIds.includes(String(task.projectId ?? ''))
              : true,
        )
        .filter((task) => (statuses.length ? statuses.includes(Number(task.status)) : true))
        .filter((task) =>
          priorities.length ? priorities.includes(String(task.priorityDicConfigCode)) : true,
        )
        .filter((task) => (body.code ? String(task.code).includes(String(body.code)) : true))
      const current = Number(body.current ?? 1)
      const size = Number(body.size ?? 50)
      const start = (current - 1) * size
      json(response, 200, {
        code: 20000,
        data: { records: records.slice(start, start + size), total: records.length },
      })
      return
    }

    if (pathname === projectModulePath) {
      json(response, 200, { code: 20000, data: moduleTree })
      return
    }

    if (pathname === userPagePath) {
      json(response, 200, {
        code: 20000,
        data: {
          records: [
            { id: 900, username: 'alice' },
            { id: 901, username: 'bob' },
          ],
          total: 2,
        },
      })
      return
    }

    if (pathname === iterationPath) {
      json(response, 200, {
        code: 20000,
        data: [{ id: 45, name: '迭代 45' }],
      })
      return
    }

    if (pathname === dictPath) {
      const dicts = {
        taskStatus: [
          { code: 1, name: '待处理' },
          { code: 2, name: '已完成' },
          { code: 3, name: '进行中' },
        ],
        taskCategory: [
          { code: 2, name: '前端开发' },
          { code: 1, name: '后端开发' },
        ],
        priority: [
          { code: 1, name: 'P0' },
          { code: 2, name: 'P1' },
          { code: 3, name: 'P2' },
          { code: 4, name: 'P3' },
        ],
        systemEnv: [
          { code: 0, name: 'DEV' },
          { code: 1, name: 'FAT' },
          { code: 2, name: 'UAT' },
          { code: 3, name: 'PRO' },
          { code: 4, name: 'SIT' },
        ],
        bugCategory: [
          { code: 1, name: '界面' },
          { code: 2, name: '逻辑' },
        ],
      }
      json(response, 200, { code: 20000, data: dicts[body.type] ?? [] })
      return
    }

    if (pathname === systemConfigPath) {
      json(response, 200, {
        code: 20000,
        data: [
          {
            configCode: '0',
            configValue: '功能缺陷',
            childs: [{ configCode: '001', configValue: '代码逻辑错误', childs: [] }],
          },
        ],
      })
      return
    }

    json(response, 404, { code: 40400, message: 'not found' })
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    state,
    expireTokens() {
      state.validTokens.clear()
    },
    failNext(count) {
      state.failuresRemaining = count
    },
    async close() {
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

export function pluginConfig({ baseUrl, repositoryId = 'repo', credentials, ...overrides } = {}) {
  return {
    baseUrl,
    gatewayPrefix: FIXTURE_PREFIXES.gateway,
    taskServicePrefix: FIXTURE_PREFIXES.taskService,
    adminServicePrefix: FIXTURE_PREFIXES.adminService,
    webRoot: 'web',
    repositoryId,
    assignedToUserId: 900,
    developerMap: { 900: 'bob' },
    status: '1,3',
    type: 4,
    requestIntervalMs: 5,
    retryBackoffMs: 5,
    credentials: credentials ?? { mode: 'password', account: 'alice', password: 'secret' },
    ...overrides,
  }
}
