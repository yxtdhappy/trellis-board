import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeTasks } from '../server/services/task-normalize.js'

const requirement = {
  businessId: '3001',
  code: 'R3001',
  name: '需求 A',
  type: 3,
  status: 3,
  priority: 2,
  expectCompleteTime: '2026-11-30 18:00:00',
  assignedToUserName: '张三',
  projectId: 'p1',
}

const task = {
  businessId: '10001',
  code: 'T10001',
  name: '列表页重构',
  type: 4,
  status: 3,
  priorityDicConfigCode: 2,
  assignedToUserName: '李四',
  parentType: 'STORY',
  parentId: 3001,
  parentCode: 'R3001',
  parentName: '需求 A',
  expectCompleteTime: '2026-11-20 18:00:00',
}

const bug = {
  businessId: '40001',
  code: 'B40001',
  name: '登录失败',
  type: 2,
  status: 1,
  priority: 1,
  parentType: 'STORY',
  parentId: 3001,
  parentCode: 'R3001',
  parentName: '需求 A',
}

test('normalizeTasks 统一字段名与状态/优先级文案', () => {
  const [item] = normalizeTasks({ records: [task], total: 1 })
  assert.equal(item.id, '10001')
  assert.equal(item.code, 'T10001')
  assert.equal(item.type, 4)
  assert.equal(item.kind, 'task')
  assert.equal(item.status, '进行中')
  assert.equal(item.priority, 'P1')
  assert.equal(item.assignee, '李四')
  assert.equal(item.dueDate, '2026-11-20')
  assert.equal(item.storyId, '3001')
  assert.equal(item.storyCode, 'R3001')
})

test('normalizeTasks 支持状态看板分列返回', () => {
  const items = normalizeTasks([
    { status: 3, statusName: '进行中', taskResps: [{ businessId: '1', type: 4, name: 'A' }] },
    { status: 1, statusName: '待处理', taskResps: [{ businessId: '2', type: 2, name: 'B' }] },
  ])
  assert.deepEqual(
    items.map((item) => item.status),
    ['进行中', '待处理'],
  )
})

test('normalizeTasks flatten 会展开 childTask 的嵌套 children', () => {
  const items = normalizeTasks(
    {
      children: [
        {
          businessId: '1',
          type: 4,
          name: '子任务',
          children: [{ businessId: '2', type: 4, name: '孙任务' }],
        },
      ],
    },
    { flatten: true },
  )
  assert.deepEqual(
    items.map((item) => [item.id, item.level]),
    [
      ['1', 0],
      ['2', 1],
    ],
  )
})
