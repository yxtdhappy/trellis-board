#!/usr/bin/env node
/**
 * 外部关联对账：只读统计 task_external_ref 的状态分布、历史遗留与冲突。
 *
 * 用法：
 *   node scripts/extref-reconcile.mjs --db <board.sqlite> [--project <projectId>] [--json]
 */
import fs from 'node:fs'

export function reconcileExternalRefs(db, { projectId = null } = {}) {
  const where = projectId ? 'WHERE project_id = ?' : ''
  const params = projectId ? [projectId] : []
  const rows = db
    .prepare(
      `SELECT state, namespace, legacy, COUNT(*) AS total FROM task_external_ref ${where} GROUP BY state, namespace, legacy`,
    )
    .all(...params)

  const report = {
    total: 0,
    byState: {},
    namespaces: {},
    legacy: 0,
    conflicts: 0,
  }
  for (const row of rows) {
    const count = Number(row.total) || 0
    report.total += count
    report.byState[row.state] = (report.byState[row.state] ?? 0) + count
    report.namespaces[row.namespace] = (report.namespaces[row.namespace] ?? 0) + count
    if (Number(row.legacy) === 1) report.legacy += count
    if (row.state === 'conflict') report.conflicts += count
  }
  const states = Object.entries(report.byState)
    .map(([state, count]) => `${state}=${count}`)
    .join(' ')
  report.summary = `外部关联 ${report.total} 条（${states || '空'}），遗留 ${report.legacy} 条，冲突 ${report.conflicts} 条`
  return report
}

function parseArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]
    if (item === '--json') args.json = true
    else if (item === '--db') args.db = argv[++index]
    else if (item === '--project') args.project = argv[++index]
  }
  return args
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs(process.argv.slice(2))
  if (!args.db) {
    console.error(
      '用法: node scripts/extref-reconcile.mjs --db <board.sqlite> [--project <projectId>] [--json]',
    )
    process.exit(2)
  }
  if (!fs.existsSync(args.db)) {
    console.error(`数据库不存在: ${args.db}`)
    process.exit(2)
  }
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(args.db, { readOnly: true })
  try {
    const report = reconcileExternalRefs(db, { projectId: args.project ?? null })
    if (args.json) console.log(JSON.stringify(report, null, 2))
    else console.log(report.summary)
  } finally {
    db.close()
  }
}
