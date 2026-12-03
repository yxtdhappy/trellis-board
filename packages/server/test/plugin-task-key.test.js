import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTaskService } from '../plugins/task-service.js'

test('taskKey 使用仓库 id，同时支持用仓库名反查任务', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-task-key-'))
  const taskDir = path.join(root, '.trellis', 'tasks', '12-03-demo')
  fs.mkdirSync(taskDir, { recursive: true })
  fs.writeFileSync(
    path.join(taskDir, 'task.json'),
    JSON.stringify({ id: 'demo', uid: 'uid-demo', title: '演示任务', status: 'planning' }),
  )
  try {
    const service = createTaskService({
      repositories: [{ id: 'uuid-1', name: 'repo', path: root }],
    })
    const listed = service.list({ repositoryId: 'repo' })
    assert.equal(listed.length, 1)
    assert.equal(listed[0].taskKey, 'uuid-1::12-03-demo')
    assert.equal(listed[0].projectId, 'uuid-1')

    const fetched = service.get({ taskKey: 'repo::12-03-demo' })
    assert.equal(fetched.title, '演示任务')
    assert.equal(fetched.uid, 'uid-demo')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
