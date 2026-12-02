import assert from 'node:assert/strict'
import test from 'node:test'
import { readArtifacts } from '../src/features/board/dialogs/task-detail-artifacts.ts'

test('固定产物之后追加未认领的根目录 Markdown 并去重', () => {
  const artifacts = readArtifacts({
    artifacts: {
      prd: { path: 'C:\\repo\\task\\prd.md', content: '# PRD' },
      markdownFiles: [
        { path: 'C:\\repo\\task\\prd.md', content: '# PRD' },
        { path: 'C:\\repo\\task\\notes.md', content: '# Notes' },
        { path: 'C:\\repo\\task\\api-e2e-report.md', content: '# API E2E' },
      ],
    },
  })

  assert.deepEqual(
    artifacts.map((item) => item.label),
    ['PRD', 'api-e2e-report', 'notes'],
  )
  assert.equal(artifacts[1].artifact.path, 'C:/repo/task/api-e2e-report.md')
  assert.equal(artifacts[1].artifact.content, '# API E2E')
})

test('E2E 兼容报告与标准报告并存时两者都显示', () => {
  const artifacts = readArtifacts({
    artifacts: {
      e2eReport: { path: '/repo/task/e2e-report.md', content: '# UI E2E' },
      markdownFiles: [
        { path: '/repo/task/e2e-report.md', content: '# UI E2E' },
        { path: '/repo/task/api-e2e-report.md', content: '# API E2E' },
      ],
    },
  })

  assert.deepEqual(
    artifacts.map((item) => item.label),
    ['E2E 报告', 'api-e2e-report'],
  )
})
