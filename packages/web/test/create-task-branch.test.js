import assert from 'node:assert/strict'
import test from 'node:test'
import { chooseCreateTaskBranch } from '../src/lib/create-task-branch.js'

const taskSpaces = [
  { id: 'space-main', branchName: 'main' },
  { id: 'space-dev', branchName: 'release/3.0.0/dev' },
]

test('当前分支精确匹配时优先于筛选分支', () => {
  assert.deepEqual(
    chooseCreateTaskBranch({
      taskSpaces,
      currentBranch: ' release/3.0.0/dev ',
      preferredTaskSpaceId: 'space-main',
    }),
    {
      taskSpaceId: 'space-dev',
      source: 'current-branch',
      currentBranch: 'release/3.0.0/dev',
      currentBranchOnBoard: true,
    },
  )
})

test('当前分支未在 Board 中时清空选择，不回退其他分支', () => {
  assert.deepEqual(
    chooseCreateTaskBranch({
      taskSpaces,
      currentBranch: 'feature/unregistered',
      preferredTaskSpaceId: 'space-main',
    }),
    {
      taskSpaceId: '',
      source: 'manual',
      currentBranch: 'feature/unregistered',
      currentBranchOnBoard: false,
    },
  )
})

test('无法读取当前分支时依次回退筛选分支和唯一分支', () => {
  assert.deepEqual(
    chooseCreateTaskBranch({
      taskSpaces,
      currentBranch: null,
      preferredTaskSpaceId: 'space-dev',
    }),
    {
      taskSpaceId: 'space-dev',
      source: 'preferred',
      currentBranch: null,
      currentBranchOnBoard: false,
    },
  )
  assert.deepEqual(
    chooseCreateTaskBranch({
      taskSpaces: [taskSpaces[0]],
      currentBranch: '',
      preferredTaskSpaceId: 'missing',
    }),
    {
      taskSpaceId: 'space-main',
      source: 'single-branch',
      currentBranch: null,
      currentBranchOnBoard: false,
    },
  )
})

test('多分支且没有默认值时要求手动选择，并忽略无效 taskSpace', () => {
  assert.deepEqual(
    chooseCreateTaskBranch({
      taskSpaces: [
        ...taskSpaces,
        { id: '', branchName: 'broken' },
        { id: 'space-empty', branchName: '  ' },
        { id: 'space-main', branchName: 'duplicate' },
      ],
      currentBranch: null,
      preferredTaskSpaceId: '',
    }),
    {
      taskSpaceId: '',
      source: 'manual',
      currentBranch: null,
      currentBranchOnBoard: false,
    },
  )
  assert.deepEqual(chooseCreateTaskBranch(), {
    taskSpaceId: '',
    source: 'manual',
    currentBranch: null,
    currentBranchOnBoard: false,
  })
})
