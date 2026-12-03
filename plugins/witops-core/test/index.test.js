import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHarness, startHttpServer } from '@trellis-board/test-support/plugin-runtime.js'
import { readExecutionMap } from '../../../packages/server/execution-store.js'
import {
  createTaskRepository,
  createWitopsFixture,
  pluginConfig,
  SAMPLE_DETAIL,
  SAMPLE_PRODUCT_REQUIREMENT,
  SAMPLE_PROJECT_REQUIREMENT,
} from './fixtures/witops-fixture.js'
import {
  htmlToMarkdown,
  safeHtmlToMarkdown,
  validateMarkdown,
} from '../server/services/html-to-markdown.js'
import { buildTaskDraft, resolveAssignee, workTypeFromCategory } from '../server/services/mapper.js'
import { describeTaskError, failureResult } from '../server/services/dispatch.js'
import { createWitopsClient, resolvePaths } from '../server/services/witops-client.js'

const PLUGIN_ID = 'witops-core'
const PLUGIN_MODULE = fileURLToPath(new URL('../index.js', import.meta.url))

async function setup({
  fixtureOptions,
  config: configOverrides,
  secrets = null,
  userProvider = null,
} = {}) {
  const fixture = await createWitopsFixture(fixtureOptions)
  const repo = createTaskRepository()
  const harness = await createHarness({
    plugins: [
      {
        id: PLUGIN_ID,
        module: PLUGIN_MODULE,
        enabled: true,
        config: pluginConfig({ baseUrl: fixture.baseUrl, ...configOverrides }),
      },
    ],
    repositories: repo.repositories,
    secrets,
    userProvider,
    hostVersion: '0.2.0',
  })
  const http = await startHttpServer(harness.runtime)
  return {
    fixture,
    repo,
    harness,
    http,
    secretsFile: harness.workspace.secretsFile,
    async cleanup() {
      await http.close()
      await harness.cleanup()
      fs.rmSync(repo.root, { recursive: true, force: true })
      await fixture.close()
    },
  }
}

async function call(http, pathname, options = {}) {
  const response = await fetch(`${http.baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers: { 'content-type': 'application/json' },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, text, json }
}

function dispatch(context, body) {
  const payload = body ? { taskType: body.taskType || 'simple', ...body } : body
  return call(context.http, `/api/plugins/${PLUGIN_ID}/dispatch`, { method: 'POST', body: payload })
}

function agentCall(context, pathname, body) {
  return call(context.http, `/api/plugins/${PLUGIN_ID}/agent${pathname}`, {
    method: body === undefined ? 'GET' : 'POST',
    body,
  })
}

function writeAgentLinkTask(repoRoot, taskId = 'agent-api-link') {
  const dir = path.join(repoRoot, '.trellis', 'tasks', `11-30-${taskId}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'task.json'),
    JSON.stringify(
      {
        id: taskId,
        title: 'Agent API 关联任务',
        status: 'planning',
        meta: {},
      },
      null,
      2,
    ),
  )
  return `repo::11-30-${taskId}`
}

function findTaskDirectory(repoRoot) {
  const tasksRoot = path.join(repoRoot, '.trellis', 'tasks')
  const names = fs.readdirSync(tasksRoot).filter((name) => /^\d{2}-\d{2}-/.test(name))
  assert.equal(names.length, 1, `应只创建一个任务目录，实际: ${names.join(',')}`)
  return path.join(tasksRoot, names[0])
}

function findTaskDirectories(repoRoot) {
  const tasksRoot = path.join(repoRoot, '.trellis', 'tasks')
  return fs
    .readdirSync(tasksRoot)
    .filter((name) => /^\d{2}-\d{2}-/.test(name))
    .map((name) => path.join(tasksRoot, name))
}

function readTaskJson(directory) {
  return JSON.parse(fs.readFileSync(path.join(directory, 'task.json'), 'utf8'))
}

test('宿主 stderr 优先暴露 error 行，不把 usage 当原因', () => {
  const stderr =
    'usage: task.py [-h]\r\n               {create,add-context,validate} ...\r\n' +
    'task.py: error: unrecognized arguments: --work-type=backend\r\n'
  assert.equal(
    describeTaskError(stderr),
    'task.py: error: unrecognized arguments: --work-type=backend',
  )
  assert.equal(describeTaskError(''), '下发失败')
  assert.equal(
    describeTaskError('\u001b[31mError: --description is required\u001b[0m'),
    'Error: --description is required',
  )
  assert.match(
    describeTaskError('Task already exists: 2026-11-25-probe', 'fallback-slug'),
    /2026-11-25-probe/,
  )
})

test('下发失败保留应用错误码，用于面板回到环境门', () => {
  assert.deepEqual(
    failureResult(Object.assign(new Error('x'), { code: 1011 }), 'spawn python EACCES'),
    {
      status: 'failed',
      reason: 'spawn python EACCES',
      code: 1011,
    },
  )
  assert.deepEqual(failureResult(new Error('x'), '普通失败'), {
    status: 'failed',
    reason: '普通失败',
  })
  assert.deepEqual(failureResult({ code: -32603 }, 'RPC 内部错误'), {
    status: 'failed',
    reason: 'RPC 内部错误',
  })
  assert.deepEqual(failureResult({ code: 'EACCES' }, 'spawn EACCES'), {
    status: 'failed',
    reason: 'spawn EACCES',
  })
})

test('HTML 转换：标题、列表、表格表头、围栏与实体', () => {
  const html = [
    '<h2>背景</h2>',
    '<p>需要<strong>重构</strong>，参考<a href="https://example.test/doc" target="_blank">文档</a>。</p>',
    '<ul><li>第一项</li><li>第二项<ul><li>子项</li></ul></li></ul>',
    '<table style="width:100%"><colgroup><col width="10"></colgroup>',
    '<tr><th>字段</th><th>说明</th></tr><tr><td>a</td><td>b|c</td></tr></table>',
    '<pre><code>npm test\nnode index.js</code></pre>',
    '<p>结束&nbsp;行<br>换行</p>',
  ].join('')
  const markdown = htmlToMarkdown(html)
  assert.match(markdown, /^## 背景$/m)
  assert.match(markdown, /\*\*重构\*\*/)
  assert.match(markdown, /\[文档\]\(https:\/\/example\.test\/doc\)/)
  assert.match(markdown, /^- 第一项$/m)
  assert.match(markdown, /^  - 子项$/m)
  assert.match(markdown, /^\| 字段 \| 说明 \|$/m)
  assert.match(markdown, /^\| --- \| --- \|$/m)
  assert.match(markdown, /b\\\|c/)
  assert.match(markdown, /```text\nnpm test\nnode index\.js\n```/)
  assert.doesNotMatch(markdown, /style=|colgroup|\[object Object\]/)
  assert.equal(validateMarkdown(markdown).ok, true)
})

test('HTML 转换：结构校验失败时回退纯文本', () => {
  const broken = '<p>段落</p><pre>```js\nconst a = 1;</pre>'
  const { markdown, validation } = safeHtmlToMarkdown(broken)
  assert.equal(validation.ok, false)
  assert.match(markdown, /段落/)
  assert.match(markdown, /const a = 1/)
  assert.doesNotMatch(markdown, /```text/)
})

test('负责人解析：developerMap[assignedToUserId] 优先，其次默认 assignee', () => {
  assert.equal(resolveAssignee(900, { developerMap: { 900: 'bob' } }), 'bob')
  assert.equal(resolveAssignee('901', {}), '')
  assert.equal(resolveAssignee(900, { assignee: 'bob' }), 'bob')
  assert.equal(resolveAssignee(null, { assignee: 'carol' }), 'carol')
  assert.equal(resolveAssignee(null, {}), '')
})

test('WitOps 客户端允许覆盖流程定义与流程启动路径', () => {
  const paths = resolvePaths({
    gatewayPrefix: '/gateway',
    commonFlowServicePrefix: '/flow',
    paths: {
      flowDefinitions: '/custom/definitions',
      startFlow: '/custom/start',
    },
  })
  assert.equal(paths.flowDefinitions, '/gateway/flow/custom/definitions')
  assert.equal(paths.startFlow, '/gateway/flow/custom/start')
})

test('buildTaskDraft 生成标题、PRD、meta 与 HTML 原文', () => {
  const draft = buildTaskDraft({
    detail: {
      businessId: '10001',
      code: 'T10001',
      name: '列表页重构',
      status: 3,
      priority: 2,
      categoryDicConfigCode: 2,
      developerName: 'bob',
      assignedToUserId: 900,
      storyId: 3001,
      parentType: 'STORY',
      parentId: 3001,
      parentCode: 'R3001',
      parentName: '需求 A',
      mentionTime: '2026-11-01 08:00:00',
      expectCompleteTime: '2026-11-20 18:00:00',
      description: '<table><tr><th>字段</th></tr><tr><td>a</td></tr></table>',
    },
    type: 4,
    businessId: '10001',
    config: { assignee: 'bob', keepRaw: true, agentId: 'opencode' },
    baseUrl: 'https://platform.example',
    webRoot: 'web',
  })
  assert.equal(draft.slug, 'T10001')
  assert.match(draft.title, /T10001/)
  assert.match(draft.taskMarkdown, /^\| 字段 \| 值 \|$/m)
  assert.match(draft.prd, /平台原文在 `task\.md`/)
  assert.match(draft.prd, /prd\.md 尚未生成/)
  // 占位文本不能包含流程指令：流程会演进，写死步骤会误导 agent。
  assert.doesNotMatch(draft.prd, /trellis-brainstorm/)
  assert.doesNotMatch(draft.prd, /- \[ \]/)
  assert.equal(draft.meta.witops.businessId, '10001')
  assert.equal(draft.meta.agent, 'opencode')
  assert.match(draft.meta.witops.url, /nodeTaskDetail\/4\/10001$/)
  assert.equal(draft.meta.witops.storyId, '3001')
  assert.equal(draft.meta.witops.storyCode, 'R3001')
  assert.equal(draft.meta.witops.storyName, '需求 A')
  assert.match(draft.taskMarkdown, /\| 需求 \| R3001 需求 A \|/)
  assert.match(draft.description, /所属需求 R3001（需求 A），需求 id 3001/)
  assert.match(draft.taskMarkdown, /提出时间/)
  assert.equal(draft.extraFiles['task.md'], draft.taskMarkdown)
  assert.match(draft.extraFiles['prd.witops.html'], /<table>/)
  assert.match(
    draft.description,
    /https:\/\/platform\.example\/#\/web\/commonDetail\/nodeTaskDetail\/4\/10001/,
  )
})

test('平台 code 作为目录标识，缺失时回退通用标识', () => {
  const coded = buildTaskDraft({
    detail: { businessId: '20002', code: 'T20002', name: '测试任务' },
    type: 4,
    businessId: '20002',
    config: { assignee: 'bob' },
  })
  assert.equal(coded.slug, 'T20002')

  const fallback = buildTaskDraft({
    detail: { businessId: '20003', name: '无编号任务' },
    type: 4,
    businessId: '20003',
    config: { assignee: 'bob' },
  })
  assert.equal(fallback.slug, 'witops-4-20003')
})

test('GET /mine 登录后拉取并映射列表', async () => {
  const context = await setup()
  try {
    const response = await call(context.http, `/api/plugins/${PLUGIN_ID}/mine`)
    assert.equal(response.status, 200)
    const byId = new Map(response.json.items.map((item) => [item.id, item]))
    assert.equal(byId.size, 5)
    const item = byId.get('10001')
    assert.equal(item.kind, 'task')
    assert.equal(item.kindLabel, '任务')
    assert.equal(item.code, 'T10001')
    assert.equal(item.status, '进行中')
    assert.equal(item.dueDate, '2026-11-20')
    assert.equal(item.storyId, '3001')
    assert.equal(item.storyCode, 'R3001')
    assert.equal(item.storyName, '需求 A')
    assert.match(item.storyUrl, /nodeTaskDetail\/3\/3001$/)
    assert.deepEqual(item.trellisTasks, [])
    assert.equal(byId.get('3001').kind, 'requirement')
    assert.equal(byId.get('40001').kind, 'bug')
    assert.equal(byId.get('50001').kind, 'workOrder')
    assert.equal(byId.get('10004').kind, 'task')
    assert.equal(context.fixture.state.logins, 1)
  } finally {
    await context.cleanup()
  }
})

test('POST /dispatch 创建任务、写 PRD 与 meta，并保证幂等', async () => {
  const context = await setup()
  try {
    const first = await dispatch(context, { items: [{ businessId: '10001', type: 4 }] })
    assert.equal(first.status, 200)
    assert.equal(first.json.summary.imported, 1)
    const taskKey = first.json.results[0].taskKey
    assert.match(taskKey, /^repo::\d{2}-\d{2}-T10001$/)

    const directory = findTaskDirectory(context.repo.repositoryPath)
    const taskMarkdown = fs.readFileSync(path.join(directory, 'task.md'), 'utf8')
    assert.match(taskMarkdown, /^\| 字段 \| 值 \|$/m)
    assert.match(taskMarkdown, /```text\nnpm test/)
    assert.match(taskMarkdown, /- 拆分组件/)
    assert.match(taskMarkdown, /https:\/\/example\.test\/doc/)
    assert.doesNotMatch(taskMarkdown, /\[object Object\]/)
    assert.equal(validateMarkdown(taskMarkdown).ok, true)

    const prd = fs.readFileSync(path.join(directory, 'prd.md'), 'utf8')
    assert.match(prd, /prd\.md 尚未生成/)
    assert.match(prd, /平台原文在 `task\.md`/)
    assert.doesNotMatch(prd, /trellis-brainstorm/)
    assert.doesNotMatch(prd, /- \[ \]/)
    assert.match(prd, /^# /)

    const taskJson = JSON.parse(fs.readFileSync(path.join(directory, 'task.json'), 'utf8'))
    assert.equal(taskJson.meta.witops.businessId, '10001')
    assert.equal(taskJson.meta.witops.storyId, '3001')
    assert.equal(taskJson.meta.witops.storyCode, 'R3001')
    assert.equal(taskJson.meta.witops.storyName, '需求 A')
    assert.equal(taskJson.work_type, 'frontend')
    assert.equal(taskJson.meta.label_default_from, 'witops-category')
    assert.match(taskMarkdown, /\| 需求链接 \| .*nodeTaskDetail\/3\/3001 \|/)
    assert.equal(taskJson.assignee, 'bob')

    const second = await dispatch(context, { items: [{ businessId: '10001', type: 4 }] })
    assert.equal(second.status, 200)
    assert.equal(second.json.summary.duplicated, 1)
    assert.equal(second.json.results[0].taskKey, taskKey)
    assert.equal(
      fs
        .readdirSync(path.join(context.repo.repositoryPath, '.trellis', 'tasks'))
        .filter((name) => name.includes('T10001')).length,
      1,
    )
  } finally {
    await context.cleanup()
  }
})

test('workTypeFromCategory 只映射前端/后端，其他分类留空', () => {
  assert.equal(workTypeFromCategory('前端开发'), 'frontend')
  assert.equal(workTypeFromCategory('后端开发'), 'backend')
  assert.equal(workTypeFromCategory('测试任务'), '')
  assert.equal(workTypeFromCategory(''), '')
  assert.equal(workTypeFromCategory(null), '')
})

test('父节点是任务时不算需求，任务 meta 不带 story', () => {
  const draft = buildTaskDraft({
    detail: {
      businessId: '30003',
      code: 'T30003',
      name: '子任务',
      parentType: 'TASK',
      parentId: 29999,
      parentCode: 'T29999',
      parentName: '父任务',
    },
    type: 4,
    businessId: '30003',
    config: { assignee: 'bob' },
  })
  assert.equal(draft.meta.witops.storyId, null)
  assert.equal(draft.meta.witops.storyCode, null)
  assert.equal(draft.meta.witops.storyName, null)
  assert.doesNotMatch(draft.taskMarkdown, /需求链接/)
  assert.doesNotMatch(draft.description, /所属需求/)
})

test('下发时把 WitOps 截止日期写到任务 meta 与看板计划', async () => {
  const context = await setup()
  try {
    const result = await dispatch(context, { businessId: '10001' })
    assert.equal(result.status, 200)
    assert.equal(result.json.summary.imported, 1)
    assert.equal(result.json.results[0].dueDate, '2026-11-20')

    const directory = findTaskDirectory(context.repo.repositoryPath)
    const taskJson = JSON.parse(fs.readFileSync(path.join(directory, 'task.json'), 'utf8'))
    assert.equal(taskJson.meta.witops.dueDate, '2026-11-20')

    const executionKey = `repo::${taskJson.id}`
    const plan = readExecutionMap(context.harness.db, [executionKey]).get(executionKey)
    assert.equal(plan.dueDate, '2026-11-20')
  } finally {
    await context.cleanup()
  }
})

test('GET /projects 返回可选项目，下发时按指定项目创建', async () => {
  const context = await setup()
  try {
    const projects = await call(context.http, `/api/plugins/${PLUGIN_ID}/projects`)
    assert.equal(projects.status, 200)
    assert.deepEqual(
      projects.json.projects.map((item) => item.repositoryId),
      ['repo'],
    )
    assert.equal(projects.json.defaultRepositoryId, 'repo')

    const result = await dispatch(context, { businessId: '10001', repositoryId: 'repo' })
    assert.equal(result.status, 200)
    assert.equal(result.json.summary.imported, 1)
    assert.match(result.json.results[0].taskKey, /^repo::/)
  } finally {
    await context.cleanup()
  }
})

test('插件 store 里有旧记录但任务已删除时，可以重新下发', async () => {
  const context = await setup()
  try {
    context.harness.store.setState(PLUGIN_ID, 'task:4:10001', {
      taskKey: 'repo::01-01-T10001',
      title: '早已删除的任务',
    })
    const result = await dispatch(context, { businessId: '10001' })
    assert.equal(result.status, 200)
    assert.equal(result.json.summary.imported, 1)
    assert.match(result.json.results[0].taskKey, /T10001$/)
  } finally {
    await context.cleanup()
  }
})

test('去重以 task.json meta 为准：清掉插件 store 后仍不重复创建', async () => {
  const context = await setup()
  try {
    const first = await dispatch(context, { businessId: '10001' })
    assert.equal(first.json.summary.imported, 1)
    const taskKey = first.json.results[0].taskKey

    context.harness.store.setState(PLUGIN_ID, 'task:4:10001', null)
    const second = await dispatch(context, { businessId: '10001' })
    assert.equal(second.json.summary.duplicated, 1)
    assert.equal(second.json.results[0].taskKey, taskKey)
    assert.equal(context.fixture.state.detailCalls, 1, '重复下发不应再拉详情')
  } finally {
    await context.cleanup()
  }
})

test('POST /dispatch/preview 返回 draft 或 duplicated', async () => {
  const context = await setup()
  try {
    const before = await call(context.http, `/api/plugins/${PLUGIN_ID}/dispatch/preview`, {
      method: 'POST',
      body: { businessId: '10001' },
    })
    assert.equal(before.status, 200)
    assert.equal(before.json.results[0].status, 'ready')
    assert.match(before.json.results[0].draft.title, /T10001/)
    assert.equal(before.json.results[0].draft.assignee, 'bob')
    assert.match(before.json.results[0].draft.taskMarkdown, /^\| 字段 \| 值 \|$/m)
    assert.match(before.json.results[0].draft.prd, /prd\.md 尚未生成/)

    await dispatch(context, { businessId: '10001' })
    const after = await call(context.http, `/api/plugins/${PLUGIN_ID}/dispatch/preview`, {
      method: 'POST',
      body: { businessId: '10001' },
    })
    assert.equal(after.json.results[0].status, 'duplicated')
    assert.ok(after.json.results[0].taskKey)
    // 已存在任务也要能预览现有 task.md，而不是只给 duplicated 提示。
    assert.match(after.json.results[0].draft?.taskMarkdown ?? '', /T10001/)
    assert.equal(after.json.results[0].draft?.code, 'T10001')
  } finally {
    await context.cleanup()
  }
})

test('已存在任务没有 task.md 时回退预览 prd.md', async () => {
  const context = await setup()
  try {
    await dispatch(context, { businessId: '10001' })
    const directory = findTaskDirectory(context.repo.repositoryPath)
    fs.rmSync(path.join(directory, 'task.md'))
    fs.writeFileSync(path.join(directory, 'prd.md'), '# 历史 PRD\n\n旧任务内容')
    const preview = await call(context.http, `/api/plugins/${PLUGIN_ID}/dispatch/preview`, {
      method: 'POST',
      body: { businessId: '10001' },
    })
    const result = preview.json.results[0]
    assert.equal(result.status, 'duplicated')
    assert.equal(result.draft?.sourceName, 'prd.md')
    assert.match(result.draft?.taskMarkdown ?? '', /历史 PRD/)
  } finally {
    await context.cleanup()
  }
})

test('POST /sync 在 plugin_run 留下可查询的成功记录', async () => {
  const context = await setup()
  try {
    const result = await call(context.http, `/api/plugins/${PLUGIN_ID}/sync`, {
      method: 'POST',
      body: { size: 2, taskType: 'simple', workType: 'backend' },
    })
    assert.equal(result.status, 200)
    assert.ok(Array.isArray(result.json.results))

    const runs = context.harness.store.listRuns({ pluginId: PLUGIN_ID, limit: 5 })
    assert.equal(runs.length, 1)
    assert.equal(runs[0].runId, `${PLUGIN_ID}:sync:1`)
    assert.equal(runs[0].status, 'succeeded')
    assert.ok(runs[0].result.summary)

    const viaApi = await call(context.http, `/api/plugins/${PLUGIN_ID}/executions?limit=5`)
    assert.equal(viaApi.status, 200)
    assert.equal(viaApi.json.runs.length, 1)
    assert.equal(viaApi.json.runs[0].status, 'succeeded')
  } finally {
    await context.cleanup()
  }
})

test('加载四份字典并映射 env / priority', async () => {
  const context = await setup({
    fixtureOptions: {
      tasks: [{ ...SAMPLE_DETAIL, envDicConfigCode: 3, priority: 4 }],
    },
  })
  try {
    const response = await dispatch(context, { businessId: '10001' })
    assert.equal(response.status, 200)
    assert.equal(response.json.summary.imported, 1)
    const dictionaryTypes = context.fixture.state.requests
      .filter((entry) => entry.url.endsWith('/sysDicConfig/getListByKey'))
      .map((entry) => entry.body.type)
      .sort()
    assert.deepEqual(dictionaryTypes, ['priority', 'systemEnv', 'taskCategory', 'taskStatus'])
    const directory = findTaskDirectory(context.repo.repositoryPath)
    const taskJson = JSON.parse(fs.readFileSync(path.join(directory, 'task.json'), 'utf8'))
    assert.equal(taskJson.meta.witops.env, 'PRO')
    assert.equal(taskJson.meta.witops.priority, 'P3')
    assert.equal(taskJson.priority, 'P3')
  } finally {
    await context.cleanup()
  }
})

test('任务描述为空时回退父需求并标注来源', async () => {
  const context = await setup({
    fixtureOptions: {
      tasks: [
        {
          ...SAMPLE_DETAIL,
          businessId: '10003',
          code: 'T10003',
          description: '',
          parentStoryId: 3001,
        },
      ],
    },
  })
  try {
    const response = await dispatch(context, { businessId: '10003' })
    assert.equal(response.status, 200)
    assert.equal(response.json.summary.imported, 1)
    const directory = findTaskDirectory(context.repo.repositoryPath)
    const taskMarkdown = fs.readFileSync(path.join(directory, 'task.md'), 'utf8')
    assert.match(taskMarkdown, /需求描述/)
    assert.match(taskMarkdown, /来自父需求/)
    assert.match(taskMarkdown, /\| 描述来源 \| 父需求 \|/)
  } finally {
    await context.cleanup()
  }
})

test('sync 按 pages 翻页直到 maxPerSync', async () => {
  const tasks = [1, 2, 3].map((index) => ({
    ...SAMPLE_DETAIL,
    businessId: String(20000 + index),
    code: `T${20000 + index}`,
    name: `分页任务 ${index}`,
  }))
  const context = await setup({
    fixtureOptions: { tasks },
    config: { pageSize: 1, maxPerSync: 3 },
  })
  try {
    const response = await call(context.http, `/api/plugins/${PLUGIN_ID}/sync`, {
      method: 'POST',
      body: { size: 3, taskType: 'simple', workType: 'backend' },
    })
    assert.equal(response.status, 200)
    assert.equal(response.json.summary.imported, 3)
    const pageCalls = context.fixture.state.requests.filter((entry) =>
      entry.url.endsWith('/nodeTask/page'),
    )
    assert.ok(pageCalls.length >= 3, `应至少翻 3 页，实际 ${pageCalls.length}`)
  } finally {
    await context.cleanup()
  }
})

test('keepRaw 时写入 HTML 原文', async () => {
  const context = await setup({ config: { keepRaw: true, agentId: 'opencode' } })
  try {
    const response = await dispatch(context, { businessId: '10001' })
    assert.equal(response.json.summary.imported, 1)
    const directory = findTaskDirectory(context.repo.repositoryPath)
    const raw = fs.readFileSync(path.join(directory, 'prd.witops.html'), 'utf8')
    assert.match(raw, /<h2>背景<\/h2>/)
    const taskJson = JSON.parse(fs.readFileSync(path.join(directory, 'task.json'), 'utf8'))
    assert.equal(taskJson.meta.agent, 'opencode')
  } finally {
    await context.cleanup()
  }
})

test('密码模式遇到 40300 自动重登一次', async () => {
  const context = await setup()
  try {
    const listed = await call(context.http, `/api/plugins/${PLUGIN_ID}/mine`)
    assert.equal(listed.status, 200)
    context.fixture.expireTokens()
    const dispatched = await dispatch(context, { businessId: '10001' })
    assert.equal(dispatched.status, 200)
    assert.equal(dispatched.json.summary.imported, 1)
    assert.equal(context.fixture.state.logins, 2)
  } finally {
    await context.cleanup()
  }
})

test('token 模式不重试，直接返回 token 失效', async () => {
  const context = await setup({
    config: { credentials: { mode: 'token', token: 'bad-token' } },
  })
  try {
    const response = await dispatch(context, { businessId: '10001' })
    assert.equal(response.status, 401)
    assert.match(response.text, /token 已失效/)
    assert.equal(context.fixture.state.logins, 0)
    const status = await call(context.http, `/api/plugins/${PLUGIN_ID}/status`)
    assert.equal(status.json.auth.mode, 'token')
  } finally {
    await context.cleanup()
  }
})

test('缺少负责人时跳过而不创建任务', async () => {
  const noOwner = {
    businessId: '10002',
    code: 'T10002',
    name: '无负责人任务',
    type: 4,
    status: 1,
    developerName: '',
    assignedToUserId: null,
  }
  const context = await setup({ fixtureOptions: { tasks: [noOwner] } })
  try {
    const response = await dispatch(context, { businessId: '10002' })
    assert.equal(response.status, 200)
    assert.equal(response.json.summary.skipped, 1)
    assert.equal(response.json.results[0].reason, 'missing-assignee')
    const taskDirs = fs.readdirSync(path.join(context.repo.repositoryPath, '.trellis', 'tasks'))
    assert.equal(taskDirs.length, 0)
  } finally {
    await context.cleanup()
  }
})

test('5xx 按退避重试后成功', async () => {
  const context = await setup({
    config: {
      credentials: { mode: 'token', token: 'fixture-token' },
      retries: 2,
      retryBackoffMs: 5,
    },
  })
  try {
    context.fixture.failNext(2)
    const response = await dispatch(context, { businessId: '10001' })
    assert.equal(response.status, 200)
    assert.equal(response.json.summary.imported, 1)
    const detailCalls = context.fixture.state.requests.filter((item) =>
      item.url.endsWith('/nodeTask/detail'),
    )
    assert.equal(detailCalls.length, 3)
  } finally {
    await context.cleanup()
  }
})

test('请求之间保持最小间隔', async () => {
  const timestamps = []
  const client = createWitopsClient(
    {
      baseUrl: 'http://fixture',
      gatewayPrefix: '/gateway',
      taskServicePrefix: '/task-service',
      adminServicePrefix: '/admin-service',
      requestIntervalMs: 60,
      retries: 0,
    },
    {
      fetchImpl: async () => {
        timestamps.push(Date.now())
        return new Response(JSON.stringify({ code: 20000, data: [] }), { status: 200 })
      },
    },
  )
  for (const type of ['taskStatus', 'taskCategory', 'priority']) {
    await client.dictionary({ type, status: 1, size: 100 }, { token: 'fixture-token' })
  }
  assert.equal(timestamps.length, 3)
  for (let index = 1; index < timestamps.length; index += 1) {
    assert.ok(
      timestamps[index] - timestamps[index - 1] >= 50,
      `间隔过小: ${timestamps[index] - timestamps[index - 1]}ms`,
    )
  }
})

test('客户端鉴权头与路径前缀正确', async () => {
  const fixture = await createWitopsFixture()
  try {
    const client = createWitopsClient({
      baseUrl: fixture.baseUrl,
      gatewayPrefix: '/gateway',
      taskServicePrefix: '/task-service',
      adminServicePrefix: '/admin-service',
      requestIntervalMs: 0,
      retries: 0,
    })
    await client.page({ current: 1, size: 10, status: '1,3', type: 4 }, { token: 'fixture-token' })
    const request = fixture.state.requests.at(-1)
    assert.equal(request.url, '/gateway/task-service/nodeTask/page')
    assert.equal(request.token, 'fixture-token')
    await assert.rejects(
      () => client.page({ current: 1, size: 10 }, { token: 'nope' }),
      (error) => error.code === 40300 && error.authExpired === true,
    )
  } finally {
    await fixture.close()
  }
})

test('按需求号读取详情时转换为平台 id/type 契约', async () => {
  const fixture = await createWitopsFixture()
  try {
    const client = createWitopsClient({
      baseUrl: fixture.baseUrl,
      gatewayPrefix: '/gateway',
      taskServicePrefix: '/task-service',
      adminServicePrefix: '/admin-service',
      requestIntervalMs: 0,
      retries: 0,
    })
    const detail = await client.storyByCode('R3001', { token: 'fixture-token' })
    assert.equal(detail.code, 'R3001')
    const request = fixture.state.requests.at(-1)
    assert.equal(request.url, '/gateway/task-service/story/detail')
    assert.deepEqual(request.body, { id: 3001, type: 3 })
  } finally {
    await fixture.close()
  }
})

test('未配置密码时提示登录，面板登录后可以下发', async () => {
  const context = await setup({
    config: { credentials: { mode: 'password', account: 'alice' } },
  })
  try {
    const before = await call(context.http, `/api/plugins/${PLUGIN_ID}/mine`)
    assert.equal(before.status, 401)
    assert.match(before.text, /未登录/)

    const auth = await call(context.http, `/api/plugins/${PLUGIN_ID}/auth`)
    assert.equal(auth.json.status, 'anonymous')
    assert.equal(auth.json.hasStoredPassword, false)

    const login = await call(context.http, `/api/plugins/${PLUGIN_ID}/login`, {
      method: 'POST',
      body: { account: 'alice', password: 'secret' },
    })
    assert.equal(login.status, 200)
    assert.equal(login.json.auth.status, 'authenticated')
    assert.equal(login.json.auth.account, 'a***e')

    const dispatched = await dispatch(context, { businessId: '10001' })
    assert.equal(dispatched.json.summary.imported, 1)

    const logout = await call(context.http, `/api/plugins/${PLUGIN_ID}/logout`, { method: 'POST' })
    assert.equal(logout.json.auth.status, 'anonymous')
    assert.equal(context.fixture.state.logins, 1)
  } finally {
    await context.cleanup()
  }
})

test('记住密码：加密写入 secrets，可再次读取', async () => {
  const context = await setup({
    config: { credentials: { mode: 'password', account: 'alice' } },
  })
  try {
    const login = await call(context.http, `/api/plugins/${PLUGIN_ID}/login`, {
      method: 'POST',
      body: { account: 'alice', password: 'secret', remember: true },
    })
    assert.equal(login.status, 200)
    assert.equal(login.json.auth.hasStoredPassword, true)

    const raw = fs.readFileSync(context.secretsFile, 'utf8')
    assert.doesNotMatch(raw, /"secret"/)
    assert.match(raw, /"witops-core\/password": "enc:v1:/)
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(context.secretsFile).mode & 0o777, 0o600)
    }
  } finally {
    await context.cleanup()
  }
})

test('配置里带密码时首个请求自动登录，无需面板操作', async () => {
  const context = await setup()
  try {
    const response = await dispatch(context, { businessId: '10001' })
    assert.equal(response.status, 200)
    assert.equal(response.json.summary.imported, 1)
    assert.equal(context.fixture.state.logins, 1)
  } finally {
    await context.cleanup()
  }
})

test('GET /filters 返回四类数据源与筛选项', async () => {
  const context = await setup()
  try {
    const response = await call(context.http, `/api/plugins/${PLUGIN_ID}/filters`)
    assert.equal(response.status, 200)
    assert.deepEqual(
      response.json.types.map((item) => item.type),
      [3, 4, 2, 0],
    )
    assert.deepEqual(
      response.json.types.map((item) => item.name),
      ['需求', '任务', '缺陷', '工单'],
    )
    assert.ok(response.json.priorities.some((item) => item.code === '1' && item.name === 'P0'))
    assert.ok(response.json.statuses.some((item) => item.code === '3' && item.name === '进行中'))
    assert.deepEqual(
      response.json.categories.map((item) => item.code),
      ['1', '2'],
    )
  } finally {
    await context.cleanup()
  }
})

test('GET /mine 支持类型、编号、优先级、分类与负责人筛选', async () => {
  const context = await setup()
  try {
    const filtered = await call(
      context.http,
      `/api/plugins/${PLUGIN_ID}/mine?types=0,2&code=B40001&priority=1&categories=2`,
    )
    assert.equal(filtered.status, 200)
    assert.equal(filtered.json.items.length, 1)
    assert.equal(filtered.json.items[0].id, '40001')
    assert.equal(filtered.json.items[0].kind, 'bug')
    assert.equal(filtered.json.items[0].category, '前端开发')
    assert.equal(filtered.json.items[0].categoryCode, '2')

    const pageCalls = context.fixture.state.requests.filter((entry) =>
      entry.url.endsWith('/nodeTask/page'),
    )
    assert.ok(pageCalls.length >= 2)
    assert.ok(pageCalls.every((entry) => entry.body.assignedToUserId === 900))
    assert.ok(pageCalls.every((entry) => entry.body.categories === undefined))

    const none = await call(context.http, `/api/plugins/${PLUGIN_ID}/mine?types=2&categories=1`)
    assert.equal(none.status, 200)
    assert.equal(none.json.items.length, 0)

    const allUsers = await call(
      context.http,
      `/api/plugins/${PLUGIN_ID}/mine?types=2&allUsers=1&refresh=1`,
    )
    assert.equal(allUsers.status, 200)
    const lastPage = context.fixture.state.requests
      .filter((entry) => entry.url.endsWith('/nodeTask/page'))
      .at(-1)
    assert.equal(lastPage.body.assignedToUserId, undefined)
  } finally {
    await context.cleanup()
  }
})

test('需求下发创建父子任务，写入 base_branch 与 parentBusinessId', async () => {
  const context = await setup()
  try {
    const result = await dispatch(context, {
      businessId: '3001',
      type: 3,
      baseBranch: 'feature/witops',
      includeChildren: true,
      workType: 'backend',
    })
    assert.equal(result.status, 200)
    assert.equal(result.json.summary.imported, 1)
    assert.equal(result.json.results[0].childSummary.imported, 2)

    const directories = findTaskDirectories(context.repo.repositoryPath)
    assert.equal(directories.length, 3)
    const parent = directories.find((directory) => directory.endsWith('R3001'))
    const child = directories.find((directory) => directory.endsWith('T10004'))
    assert.ok(parent, `缺少父任务目录: ${directories.join(', ')}`)
    assert.ok(child, `缺少子任务目录: ${directories.join(', ')}`)

    const parentJson = readTaskJson(parent)
    assert.equal(parentJson.base_branch, 'feature/witops')
    assert.deepEqual(
      [...parentJson.children].sort(),
      directories
        .filter((directory) => directory !== parent)
        .map((directory) => path.basename(directory))
        .sort(),
    )

    const childJson = readTaskJson(child)
    assert.equal(childJson.base_branch, 'feature/witops')
    assert.equal(childJson.parent, path.basename(parent))
    assert.equal(childJson.meta.witops.parentBusinessId, '3001')
    assert.equal(childJson.meta.witops.storyId, '3001')
  } finally {
    await context.cleanup()
  }
})

test('重复下发需求时只补建缺失的子任务', async () => {
  const context = await setup()
  try {
    const first = await dispatch(context, {
      businessId: '3001',
      type: 3,
      includeChildren: false,
      workType: 'backend',
    })
    assert.equal(first.json.summary.imported, 1)
    assert.equal(findTaskDirectories(context.repo.repositoryPath).length, 1)

    const second = await dispatch(context, {
      businessId: '3001',
      type: 3,
      includeChildren: true,
      workType: 'backend',
    })
    assert.equal(second.json.summary.duplicated, 1)
    assert.equal(second.json.results[0].childSummary.imported, 2)
    assert.equal(findTaskDirectories(context.repo.repositoryPath).length, 3)
  } finally {
    await context.cleanup()
  }
})

test('需求预览返回 task.md 与已拆分子任务', async () => {
  const context = await setup()
  try {
    const preview = await call(context.http, `/api/plugins/${PLUGIN_ID}/dispatch/preview`, {
      method: 'POST',
      body: { businessId: '3001', type: 3 },
    })
    assert.equal(preview.status, 200)
    assert.equal(preview.json.results[0].status, 'ready')
    assert.match(preview.json.results[0].draft.taskMarkdown, /需求整体目标/)
    assert.equal(preview.json.results[0].children.length, 2)
    assert.deepEqual(preview.json.results[0].children.map((child) => child.code).sort(), [
      'T10001',
      'T10004',
    ])
  } finally {
    await context.cleanup()
  }
})

test('零配置自动关联：WitOps 登录用户匹配 .trellis/.developer 并写入 store 绑定', async () => {
  const context = await setup({ config: { developerMap: {}, assignee: '' } })
  try {
    fs.writeFileSync(
      path.join(context.repo.repositoryPath, '.trellis', '.developer'),
      'name=yuhaojie\ninitialized_at=2026-11-24T00:00:00Z\n',
    )
    fs.mkdirSync(path.join(context.repo.repositoryPath, '.trellis', 'workspace', 'yuhaojie'), {
      recursive: true,
    })

    const dispatched = await dispatch(context, { businessId: '10001' })
    assert.equal(dispatched.status, 200)
    assert.equal(dispatched.json.summary.imported, 1)

    const [taskDir] = findTaskDirectories(context.repo.repositoryPath)
    const taskJson = readTaskJson(taskDir)
    assert.equal(taskJson.assignee, 'yuhaojie')

    const devs = await call(context.http, `/api/plugins/${PLUGIN_ID}/developers?repositoryId=repo`)
    assert.equal(devs.status, 200)
    assert.equal(devs.json.currentDeveloper, 'yuhaojie')
    assert.equal(devs.json.bindings['900'], 'yuhaojie')
  } finally {
    await context.cleanup()
  }
})

test('零配置回退：trellis.user.current 用户名匹配 .trellis/workspace 成员', async () => {
  const context = await setup({
    config: { developerMap: {}, assignee: '' },
    userProvider: () => ({
      userId: 'user-alice',
      username: 'alice',
      displayName: 'Alice',
    }),
  })
  try {
    fs.mkdirSync(path.join(context.repo.repositoryPath, '.trellis', 'workspace', 'alice'), {
      recursive: true,
    })

    const dispatched = await dispatch(context, { businessId: '10001' })
    assert.equal(dispatched.status, 200)
    assert.equal(dispatched.json.summary.imported, 1)

    const [taskDir] = findTaskDirectories(context.repo.repositoryPath)
    const taskJson = readTaskJson(taskDir)
    assert.equal(taskJson.assignee, 'alice')
  } finally {
    await context.cleanup()
  }
})

test('缺少负责人返回结构化诊断，并支持弹窗手动选择与记住映射', async () => {
  const unknownOwner = {
    businessId: '72411',
    code: 'T72411',
    name: '跨人任务',
    type: 4,
    status: 1,
    developerName: '',
    assignedToUserId: 161,
  }
  const context = await setup({
    fixtureOptions: { tasks: [unknownOwner] },
    config: { developerMap: {}, assignee: '' },
  })
  try {
    const skipped = await dispatch(context, { businessId: '72411' })
    assert.equal(skipped.status, 200)
    assert.equal(skipped.json.summary.skipped, 1)
    const entry = skipped.json.results[0]
    assert.equal(entry.reason, 'missing-assignee')
    assert.equal(entry.details.witopsUserId, '161')
    assert.ok(Array.isArray(entry.details.availableDevelopers))
    assert.ok(entry.details.availableDevelopers.includes('bob'))
    assert.match(entry.message, /可选 Trellis 成员/)

    const explicit = await dispatch(context, {
      businessId: '72411',
      assignee: 'bob',
      rememberBinding: true,
      workType: 'backend',
    })
    assert.equal(explicit.status, 200)
    assert.equal(explicit.json.summary.imported, 1)
    const [taskDir] = findTaskDirectories(context.repo.repositoryPath)
    assert.equal(readTaskJson(taskDir).assignee, 'bob')

    const devs = await call(context.http, `/api/plugins/${PLUGIN_ID}/developers?repositoryId=repo`)
    assert.equal(devs.status, 200)
    assert.equal(devs.json.bindings['161'], 'bob')

    const putBind = await call(context.http, `/api/plugins/${PLUGIN_ID}/developer-bindings`, {
      method: 'PUT',
      body: { repositoryId: 'repo', witopsUserId: '162', assignee: 'bob' },
    })
    assert.equal(putBind.status, 200)
    assert.equal(putBind.json.bindings['162'], 'bob')
  } finally {
    await context.cleanup()
  }
})

test('Agent API：状态、需求上下文与无写入预检', async () => {
  const context = await setup()
  try {
    const status = await agentCall(context, '/status')
    assert.equal(status.status, 200)
    assert.equal(status.json.ready, true)
    assert.equal(status.json.authenticated, true)
    assert.equal(status.json.capabilities.requirementCreate, false)

    const requirement = await agentCall(context, '/requirement?code=r3001')
    assert.equal(requirement.status, 200)
    assert.equal(requirement.json.mode, 'product')
    assert.equal(requirement.json.storyId, '3001')
    assert.equal(requirement.json.productId, 1285)

    const projects = await agentCall(context, '/catalog/projects?kind=product')
    assert.equal(projects.status, 200)
    assert.ok(projects.json.items.some((item) => item.kind === 'product'))
    const modules = await agentCall(context, '/catalog/modules?productId=1285')
    assert.equal(modules.status, 200)
    assert.ok(modules.json.items.some((item) => item.id === 4402))
    const users = await agentCall(context, '/catalog/users?query=alice')
    assert.equal(users.status, 200)
    assert.ok(users.json.items.some((item) => item.id === 900))
    const dictionaries = await agentCall(context, '/catalog/dictionaries?kind=task')
    assert.equal(dictionaries.status, 200)
    assert.ok(dictionaries.json.dictionaries.taskCategory.length > 0)
    const bugDictionaries = await agentCall(context, '/catalog/dictionaries?kind=bug')
    assert.equal(bugDictionaries.status, 200)
    assert.ok(
      bugDictionaries.json.dictionaries.bugReason.some(
        (item) => item.code === '001' && item.name === '代码逻辑错误',
      ),
    )
    const flows = await agentCall(context, '/flows?kind=task')
    assert.equal(flows.status, 200)
    assert.equal(flows.json.items[0].key, 'process_frvvi6zu')

    const preview = await agentCall(context, '/preview', {
      kind: 'task',
      requirementCode: 'R3001',
      fields: {
        name: 'Agent 预览任务',
        categoryDicConfigCode: '1',
        assignedToUserId: 900,
        dateRange: ['2026-12-01', '2026-12-04'],
      },
    })
    assert.equal(preview.status, 200)
    assert.equal(preview.json.mode, 'product')
    assert.equal(preview.json.payload.flag, 2)
    assert.equal(preview.json.payload.productId, 1285)
    assert.equal(preview.json.payload.storyId, 3001)
    assert.equal(preview.json.missing.length, 0)
    assert.equal(context.fixture.state.saveCalls, 0)
    assert.equal(context.fixture.state.flowStartCalls, 0)

    const incomplete = await agentCall(context, '/preview', {
      kind: 'bug',
      requirementCode: 'R3001',
      fields: { name: '缺字段缺陷' },
    })
    assert.equal(incomplete.status, 200)
    assert.ok(incomplete.json.missing.includes('envDicConfigCode'))
    assert.ok(incomplete.json.missing.includes('description'))

    const unconfirmed = await agentCall(context, '/create', {
      kind: 'task',
      requirementCode: 'R3001',
      fields: {
        name: 'Agent 预览任务',
        categoryDicConfigCode: '1',
        assignedToUserId: 900,
        dateRange: ['2026-12-01', '2026-12-04'],
      },
      idempotencyKey: preview.json.idempotencyKey,
      payloadHash: preview.json.payloadHash,
    })
    assert.equal(unconfirmed.status, 400)
    assert.equal(unconfirmed.json.code, 'CONFIRMATION_REQUIRED')
    assert.equal(context.fixture.state.saveCalls, 0)

    const credentialLeak = await agentCall(context, '/preview', {
      kind: 'task',
      requirementCode: 'R3001',
      password: 'must-not-be-accepted',
    })
    assert.equal(credentialLeak.status, 400)
    assert.equal(credentialLeak.json.code, 'INVALID_FIELDS')
    assert.equal(context.fixture.state.saveCalls, 0)
  } finally {
    await context.cleanup()
  }
})

test('Agent API：需求详情缺少平台编号时拒绝关联', async () => {
  const context = await setup({
    fixtureOptions: { requirementOverrides: { code: '', businessCode: '' } },
  })
  try {
    const response = await agentCall(context, '/requirement?code=R3001')
    assert.equal(response.status, 409)
    assert.equal(response.json.code, 'REQUIREMENT_CODE_MISSING')
    assert.equal(context.fixture.state.saveCalls, 0)
    assert.equal(context.fixture.state.flowStartCalls, 0)
  } finally {
    await context.cleanup()
  }
})

test('Agent API：task/save 未返回业务编号时用内部 id 继续核验', async () => {
  const context = await setup({
    fixtureOptions: { saveResponseWithoutBusinessId: true },
  })
  try {
    const request = {
      kind: 'task',
      requirementCode: 'R3001',
      fields: {
        name: '内部 ID 核验任务',
        categoryDicConfigCode: '1',
        assignedToUserId: 900,
        dateRange: ['2026-12-01', '2026-12-04'],
      },
    }
    const preview = await agentCall(context, '/preview', request)
    const created = await agentCall(context, '/create', {
      ...request,
      confirm: true,
      idempotencyKey: preview.json.idempotencyKey,
      payloadHash: preview.json.payloadHash,
    })
    assert.equal(created.status, 200, created.text)
    assert.equal(created.json.operation.stage, 'completed')
    assert.match(created.json.result.code, /^T\d+$/)
  } finally {
    await context.cleanup()
  }
})

test('Agent API：未登录时状态可读，业务接口返回明确登录提示', async () => {
  const context = await setup({
    config: { credentials: { mode: 'password', account: 'alice' } },
  })
  try {
    const status = await agentCall(context, '/status')
    assert.equal(status.status, 200)
    assert.equal(status.json.ready, false)
    assert.equal(status.json.auth.status, 'anonymous')
    assert.match(status.json.hint, /登录/)

    const requirement = await agentCall(context, '/requirement?code=R3001')
    assert.equal(requirement.status, 401)
    assert.equal(requirement.json.code, 'WITOPS_NOT_LOGGED_IN')
    assert.match(requirement.json.error, /面板登录/)
  } finally {
    await context.cleanup()
  }
})

test('Agent API：插件重启后从持久化会话恢复登录状态', async () => {
  const context = await setup({
    config: { credentials: { mode: 'password', account: 'alice' } },
  })
  try {
    const login = await call(context.http, `/api/plugins/${PLUGIN_ID}/session`, {
      method: 'POST',
      body: { account: 'alice', password: 'secret' },
    })
    assert.equal(login.status, 200)

    await context.harness.supervisor.stopPlugin(PLUGIN_ID)
    await context.harness.supervisor.startPlugin(PLUGIN_ID)

    const status = await agentCall(context, '/status')
    assert.equal(status.status, 200)
    assert.equal(status.json.ready, true)
    assert.equal(status.json.auth.source, 'stored')
    assert.equal(status.json.auth.hasStoredSession, true)
    assert.equal(context.fixture.state.logins, 1)
  } finally {
    await context.cleanup()
  }
})

test('Agent API：产品任务创建、幂等和 meta.witops 写回', async () => {
  const context = await setup()
  try {
    const taskKey = writeAgentLinkTask(context.repo.repositoryPath)
    const request = {
      kind: 'task',
      requirementCode: 'R3001',
      fields: {
        name: 'Agent 创建任务',
        categoryDicConfigCode: '1',
        assignedToUserId: 900,
        dateRange: ['2026-12-01', '2026-12-04'],
      },
      taskKey,
    }
    const preview = await agentCall(context, '/preview', request)
    assert.equal(preview.status, 200)
    const createBody = {
      ...request,
      confirm: true,
      idempotencyKey: preview.json.idempotencyKey,
      payloadHash: preview.json.payloadHash,
    }
    const created = await agentCall(context, '/create', createBody)
    assert.equal(created.status, 200, created.text)
    assert.equal(created.json.operation.stage, 'completed')
    assert.match(created.json.operation.result.code, /^T\d+$/)
    assert.equal(created.json.operation.link.syncStatus, 'linked')
    assert.equal(context.fixture.state.saveCalls, 1)
    assert.equal(context.fixture.state.flowStartCalls, 1)

    const taskJson = readTaskJson(
      path.join(context.repo.repositoryPath, '.trellis', 'tasks', '11-30-agent-api-link'),
    )
    assert.equal(taskJson.meta.witops.businessId, created.json.operation.result.businessId)
    assert.equal(taskJson.meta.witops.storyCode, 'R3001')
    assert.equal(taskJson.meta.witops.source, 'agent-api')

    const repeated = await agentCall(context, '/create', createBody)
    assert.equal(repeated.status, 200)
    assert.equal(repeated.json.resumed, true)
    assert.equal(context.fixture.state.saveCalls, 1)
    assert.equal(context.fixture.state.flowStartCalls, 1)

    const operation = await agentCall(
      context,
      `/operation?idempotencyKey=${encodeURIComponent(createBody.idempotencyKey)}`,
    )
    assert.equal(operation.status, 200)
    assert.equal(operation.json.operation.stage, 'completed')
  } finally {
    await context.cleanup()
  }
})

test('Agent API：项目任务、产品 Bug 和项目 Bug 使用需求模式字段', async () => {
  const context = await setup()
  try {
    const projectTaskPreview = await agentCall(context, '/preview', {
      kind: 'task',
      requirementCode: 'R3009',
      fields: {
        name: '项目任务',
        categoryDicConfigCode: '1',
        assignedToUserId: 901,
        dateRange: ['2026-12-01', '2026-12-04'],
      },
    })
    assert.equal(projectTaskPreview.status, 200)
    assert.equal(projectTaskPreview.json.payload.flag, 1)
    assert.equal(projectTaskPreview.json.payload.projectId, 77)
    assert.equal(projectTaskPreview.json.payload.productId, null)
    const projectTaskCreated = await agentCall(context, '/create', {
      kind: 'task',
      requirementCode: 'R3009',
      fields: {
        name: '项目任务',
        categoryDicConfigCode: '1',
        assignedToUserId: 901,
        dateRange: ['2026-12-01', '2026-12-04'],
      },
      confirm: true,
      idempotencyKey: projectTaskPreview.json.idempotencyKey,
      payloadHash: projectTaskPreview.json.payloadHash,
    })
    assert.equal(projectTaskCreated.status, 200, projectTaskCreated.text)
    assert.match(projectTaskCreated.json.operation.result.code, /^T\d+$/)

    const productBugPreview = await agentCall(context, '/preview', {
      kind: 'bug',
      requirementCode: 'R3001',
      fields: {
        name: '产品缺陷',
        categoryDicConfigCode: '1',
        envDicConfigCode: '1',
        assignedToUserId: 900,
        description: '<p>复现步骤</p>',
      },
    })
    assert.equal(productBugPreview.status, 200)
    assert.equal(productBugPreview.json.payload.flag, 2)
    assert.equal(productBugPreview.json.payload.sourceType, 1)
    assert.equal(productBugPreview.json.payload.projectId, null)
    const productBugCreated = await agentCall(context, '/create', {
      kind: 'bug',
      requirementCode: 'R3001',
      fields: {
        name: '产品缺陷',
        categoryDicConfigCode: '1',
        envDicConfigCode: '1',
        assignedToUserId: 900,
        description: '<p>复现步骤</p>',
      },
      confirm: true,
      idempotencyKey: productBugPreview.json.idempotencyKey,
      payloadHash: productBugPreview.json.payloadHash,
    })
    assert.equal(productBugCreated.status, 200, productBugCreated.text)
    assert.match(productBugCreated.json.operation.result.code, /^B\d+$/)

    const projectBugPreview = await agentCall(context, '/preview', {
      kind: 'bug',
      requirementCode: 'R3009',
      fields: {
        name: '项目缺陷',
        categoryDicConfigCode: '1',
        envDicConfigCode: '1',
        assignedToUserId: 901,
        description: '<p>项目复现步骤</p>',
      },
    })
    assert.equal(projectBugPreview.status, 200)
    assert.equal(projectBugPreview.json.payload.flag, 1)
    assert.equal(projectBugPreview.json.payload.projectId, 77)
    assert.equal(projectBugPreview.json.payload.storyId, 3009)
    assert.deepEqual(projectBugPreview.json.warnings, [])

    const projectBugCreated = await agentCall(context, '/create', {
      kind: 'bug',
      requirementCode: 'R3009',
      fields: {
        name: '项目缺陷',
        categoryDicConfigCode: '1',
        envDicConfigCode: '1',
        assignedToUserId: 901,
        description: '<p>项目复现步骤</p>',
      },
      confirm: true,
      idempotencyKey: projectBugPreview.json.idempotencyKey,
      payloadHash: projectBugPreview.json.payloadHash,
    })
    assert.equal(projectBugCreated.status, 200, projectBugCreated.text)
    assert.match(projectBugCreated.json.operation.result.code, /^B\d+$/)
    assert.equal(context.fixture.state.saveCalls, 3)
    assert.equal(context.fixture.state.taskSaveCalls, 1)
    assert.equal(context.fixture.state.bugSaveCalls, 2)
  } finally {
    await context.cleanup()
  }
})

test('Agent API：saveUnknown 和 flowStartFailed 可恢复且不重复保存', async () => {
  const context = await setup({
    fixtureOptions: {
      saveUnknownRemaining: 1,
      flowBusinessFailuresRemaining: 1,
    },
  })
  try {
    const request = {
      kind: 'task',
      requirementCode: 'R3001',
      fields: {
        name: '恢复测试任务',
        categoryDicConfigCode: '1',
        assignedToUserId: 900,
        dateRange: ['2026-12-01', '2026-12-04'],
      },
    }
    const preview = await agentCall(context, '/preview', request)
    const createBody = {
      ...request,
      confirm: true,
      idempotencyKey: preview.json.idempotencyKey,
      payloadHash: preview.json.payloadHash,
    }
    const unknown = await agentCall(context, '/create', createBody)
    assert.equal(unknown.status, 502)
    assert.equal(unknown.json.code, 'SAVE_UNKNOWN')
    assert.equal(unknown.json.stage, 'saveUnknown')
    assert.equal(context.fixture.state.saveCalls, 1)

    const blocked = await agentCall(context, '/create', createBody)
    assert.equal(blocked.status, 409)
    assert.equal(blocked.json.code, 'SAVE_UNKNOWN')
    assert.equal(context.fixture.state.saveCalls, 1)

    // 显式 retrySave 允许在人工核验后继续；本次 fixture 的下一次保存会成功。
    const recovered = await agentCall(context, '/create', { ...createBody, retrySave: true })
    assert.equal(recovered.status, 502)
    assert.equal(recovered.json.code, 'FLOW_START_FAILED')
    assert.equal(recovered.json.stage, 'flowStartFailed')
    assert.equal(context.fixture.state.saveCalls, 2)
    assert.equal(context.fixture.state.flowStartCalls, 1)

    const flowRetried = await agentCall(context, '/create', {
      ...createBody,
      retryFlowStart: true,
    })
    assert.equal(flowRetried.status, 200, flowRetried.text)
    assert.equal(flowRetried.json.operation.stage, 'completed')
    assert.equal(context.fixture.state.saveCalls, 2)
    assert.equal(context.fixture.state.flowStartCalls, 2)
  } finally {
    await context.cleanup()
  }
})

test('Agent API：flowStartUnknown 需要显式核验标记后恢复', async () => {
  const context = await setup({
    fixtureOptions: { flowUnknownRemaining: 1 },
  })
  try {
    const request = {
      kind: 'task',
      requirementCode: 'R3001',
      fields: {
        name: '流程未知任务',
        categoryDicConfigCode: '1',
        assignedToUserId: 900,
        dateRange: ['2026-12-01', '2026-12-04'],
      },
    }
    const preview = await agentCall(context, '/preview', request)
    const createBody = {
      ...request,
      confirm: true,
      idempotencyKey: preview.json.idempotencyKey,
      payloadHash: preview.json.payloadHash,
    }
    const unknown = await agentCall(context, '/create', createBody)
    assert.equal(unknown.status, 502)
    assert.equal(unknown.json.code, 'FLOW_START_UNKNOWN')
    assert.equal(context.fixture.state.saveCalls, 1)
    assert.equal(context.fixture.state.flowStartCalls, 1)

    const blocked = await agentCall(context, '/create', createBody)
    assert.equal(blocked.status, 409)
    assert.equal(blocked.json.code, 'FLOW_START_UNKNOWN')
    assert.equal(context.fixture.state.flowStartCalls, 1)

    const recovered = await agentCall(context, '/create', {
      ...createBody,
      retryFlowStart: true,
    })
    assert.equal(recovered.status, 200, recovered.text)
    assert.equal(recovered.json.operation.stage, 'completed')
    assert.equal(context.fixture.state.saveCalls, 1)
    assert.equal(context.fixture.state.flowStartCalls, 2)
  } finally {
    await context.cleanup()
  }
})

test('Agent API：流程启动鉴权过期返回登录提示且不重复保存', async () => {
  const context = await setup({
    config: { credentials: { mode: 'token', token: 'fixture-token' } },
    fixtureOptions: { expireAuthAfterSave: true },
  })
  try {
    const request = {
      kind: 'task',
      requirementCode: 'R3001',
      fields: {
        name: '流程鉴权过期任务',
        categoryDicConfigCode: '1',
        assignedToUserId: 900,
        dateRange: ['2026-12-01', '2026-12-04'],
      },
    }
    const preview = await agentCall(context, '/preview', request)
    const createBody = {
      ...request,
      confirm: true,
      idempotencyKey: preview.json.idempotencyKey,
      payloadHash: preview.json.payloadHash,
    }

    const expired = await agentCall(context, '/create', createBody)
    assert.equal(expired.status, 401, expired.text)
    assert.equal(expired.json.code, 'WITOPS_NOT_LOGGED_IN')
    assert.equal(expired.json.stage, 'flowStartFailed')
    assert.equal(context.fixture.state.saveCalls, 1)
    assert.equal(context.fixture.state.flowStartCalls, 0)

    const pending = await agentCall(
      context,
      `/operation?idempotencyKey=${encodeURIComponent(createBody.idempotencyKey)}`,
    )
    assert.equal(pending.json.operation.stage, 'flowStartFailed')

    context.fixture.state.validTokens.add('fixture-token')
    const recovered = await agentCall(context, '/create', createBody)
    assert.equal(recovered.status, 200, recovered.text)
    assert.equal(recovered.json.operation.stage, 'completed')
    assert.equal(context.fixture.state.saveCalls, 1)
    assert.equal(context.fixture.state.flowStartCalls, 1)
  } finally {
    await context.cleanup()
  }
})

test('Agent API：详情核验鉴权过期返回登录提示并保留已启动流程', async () => {
  const context = await setup({
    config: { credentials: { mode: 'token', token: 'fixture-token' } },
    fixtureOptions: { expireAuthAfterFlow: true },
  })
  try {
    const request = {
      kind: 'task',
      requirementCode: 'R3001',
      fields: {
        name: '核验鉴权过期任务',
        categoryDicConfigCode: '1',
        assignedToUserId: 900,
        dateRange: ['2026-12-01', '2026-12-04'],
      },
    }
    const preview = await agentCall(context, '/preview', request)
    const createBody = {
      ...request,
      confirm: true,
      idempotencyKey: preview.json.idempotencyKey,
      payloadHash: preview.json.payloadHash,
    }

    const expired = await agentCall(context, '/create', createBody)
    assert.equal(expired.status, 401, expired.text)
    assert.equal(expired.json.code, 'WITOPS_NOT_LOGGED_IN')
    assert.equal(expired.json.stage, 'verifyPending')
    assert.equal(context.fixture.state.saveCalls, 1)
    assert.equal(context.fixture.state.flowStartCalls, 1)

    const pending = await agentCall(
      context,
      `/operation?idempotencyKey=${encodeURIComponent(createBody.idempotencyKey)}`,
    )
    assert.equal(pending.json.operation.stage, 'verifyPending')

    context.fixture.state.validTokens.add('fixture-token')
    const recovered = await agentCall(context, '/create', createBody)
    assert.equal(recovered.status, 200, recovered.text)
    assert.equal(recovered.json.operation.stage, 'completed')
    assert.equal(context.fixture.state.saveCalls, 1)
    assert.equal(context.fixture.state.flowStartCalls, 1)
  } finally {
    await context.cleanup()
  }
})

test('Agent API：operation.ok 只代表 completed，并返回核验元数据', async () => {
  const context = await setup()
  try {
    const idempotencyKey = 'sha256:partial-operation-state'
    const storeKey = `agentCreate:900:${idempotencyKey}`
    const base = {
      requestId: 'agent-partial-state',
      idempotencyKey,
      payloadHash: 'sha256:payload',
      kind: 'task',
      requirementCode: 'R3001',
      result: { savedId: 900001 },
      link: null,
      error: null,
      createdAt: '2026-11-30T00:00:00.000Z',
      updatedAt: '2026-11-30T00:00:00.000Z',
      expiresAt: '2099-11-30T00:00:00.000Z',
    }
    context.harness.store.setState(PLUGIN_ID, storeKey, {
      ...base,
      stage: 'saved',
    })
    const partial = await agentCall(
      context,
      `/operation?idempotencyKey=${encodeURIComponent(idempotencyKey)}`,
    )
    assert.equal(partial.status, 200)
    assert.equal(partial.json.operation.ok, false)

    context.harness.store.setState(PLUGIN_ID, storeKey, {
      ...base,
      stage: 'completed',
      verification: 'nodeTask/detail',
      verificationDetail: { code: 'T170001', storyId: '3001' },
      checks: { code: true, story: true, fields: { priorityDicConfigCode: true } },
    })
    const completed = await agentCall(
      context,
      `/operation?idempotencyKey=${encodeURIComponent(idempotencyKey)}`,
    )
    assert.equal(completed.status, 200)
    assert.equal(completed.json.operation.ok, true)
    assert.equal(completed.json.operation.verification, 'nodeTask/detail')
    assert.equal(completed.json.operation.checks.story, true)
  } finally {
    await context.cleanup()
  }
})

test('Agent API：详情关键字段不一致时停在 verifyPending', async () => {
  const context = await setup({
    fixtureOptions: {
      detailOverrides: {
        name: '被篡改的任务标题',
        priorityDicConfigCode: '4',
      },
    },
  })
  try {
    const request = {
      kind: 'task',
      requirementCode: 'R3001',
      fields: {
        name: '字段核验任务',
        categoryDicConfigCode: '1',
        assignedToUserId: 900,
        dateRange: ['2026-12-01', '2026-12-04'],
      },
    }
    const preview = await agentCall(context, '/preview', request)
    assert.equal(preview.status, 200)
    const created = await agentCall(context, '/create', {
      ...request,
      confirm: true,
      idempotencyKey: preview.json.idempotencyKey,
      payloadHash: preview.json.payloadHash,
    })
    assert.equal(created.status, 202, created.text)
    assert.equal(created.json.code, 'VERIFY_PENDING')
    assert.equal(created.json.stage, 'verifyPending')
    assert.equal(created.json.pending, true)
    assert.equal(context.fixture.state.saveCalls, 1)
    assert.equal(context.fixture.state.flowStartCalls, 1)

    const operation = await agentCall(
      context,
      `/operation?idempotencyKey=${encodeURIComponent(preview.json.idempotencyKey)}`,
    )
    assert.equal(operation.status, 200)
    assert.equal(operation.json.operation.stage, 'verifyPending')
    assert.equal(operation.json.operation.checks.fields.name, false)
    assert.equal(operation.json.operation.checks.fields.priorityDicConfigCode, false)

    const prematureLink = await agentCall(context, '/link', {
      idempotencyKey: preview.json.idempotencyKey,
    })
    assert.equal(prematureLink.status, 409)
    assert.equal(prematureLink.json.code, 'LINK_NOT_READY')
    const stillPending = await agentCall(
      context,
      `/operation?idempotencyKey=${encodeURIComponent(preview.json.idempotencyKey)}`,
    )
    assert.equal(stillPending.json.operation.stage, 'verifyPending')
  } finally {
    await context.cleanup()
  }
})

test('Agent API：verifyPending 与 linkPending 可分别恢复', async () => {
  const verifyContext = await setup({
    fixtureOptions: { detailMissingRemaining: 1 },
  })
  try {
    const request = {
      kind: 'task',
      requirementCode: 'R3001',
      fields: {
        name: '核验恢复任务',
        categoryDicConfigCode: '1',
        assignedToUserId: 900,
        dateRange: ['2026-12-01', '2026-12-04'],
      },
    }
    const preview = await agentCall(verifyContext, '/preview', request)
    const createBody = {
      ...request,
      confirm: true,
      idempotencyKey: preview.json.idempotencyKey,
      payloadHash: preview.json.payloadHash,
    }
    const pending = await agentCall(verifyContext, '/create', createBody)
    assert.equal(pending.status, 202)
    assert.equal(pending.json.code, 'VERIFY_PENDING')
    const recovered = await agentCall(verifyContext, '/create', createBody)
    assert.equal(recovered.status, 200, recovered.text)
    assert.equal(recovered.json.operation.stage, 'completed')
    assert.equal(verifyContext.fixture.state.saveCalls, 1)
    assert.equal(verifyContext.fixture.state.flowStartCalls, 1)
  } finally {
    await verifyContext.cleanup()
  }

  const linkContext = await setup()
  try {
    const request = {
      kind: 'task',
      requirementCode: 'R3001',
      fields: {
        name: '关联恢复任务',
        categoryDicConfigCode: '1',
        assignedToUserId: 900,
        dateRange: ['2026-12-01', '2026-12-04'],
      },
      taskKey: 'repo::11-30-agent-api-link-retry',
    }
    const preview = await agentCall(linkContext, '/preview', request)
    const createBody = {
      ...request,
      confirm: true,
      idempotencyKey: preview.json.idempotencyKey,
      payloadHash: preview.json.payloadHash,
    }
    const pending = await agentCall(linkContext, '/create', createBody)
    assert.equal(pending.status, 202, pending.text)
    assert.equal(pending.json.ok, false)
    assert.equal(pending.json.pending, true)
    assert.equal(pending.json.operation.stage, 'linkPending')

    const otherTaskKey = writeAgentLinkTask(linkContext.repo.repositoryPath, 'agent-api-link-other')
    const mismatched = await agentCall(linkContext, '/link', {
      idempotencyKey: createBody.idempotencyKey,
      taskKey: otherTaskKey,
    })
    assert.equal(mismatched.status, 409, mismatched.text)
    assert.equal(mismatched.json.code, 'TRELLIS_TASK_MISMATCH')

    writeAgentLinkTask(linkContext.repo.repositoryPath, 'agent-api-link-retry')
    const linked = await agentCall(linkContext, '/link', {
      idempotencyKey: createBody.idempotencyKey,
    })
    assert.equal(linked.status, 200, linked.text)
    assert.equal(linked.json.operation.stage, 'completed')
    assert.equal(linked.json.operation.link.syncStatus, 'linked')
  } finally {
    await linkContext.cleanup()
  }
})

test('面板资源白名单包含手动关联脚本', async () => {
  const context = await setup()
  try {
    const response = await call(context.http, `/api/plugins/${PLUGIN_ID}/panel/dialogs/link.js`)
    assert.equal(response.status, 200)
    assert.match(response.text, /WitopsLinkDialog/)
  } finally {
    await context.cleanup()
  }
})
