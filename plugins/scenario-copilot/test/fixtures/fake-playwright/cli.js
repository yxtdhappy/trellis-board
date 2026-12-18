#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'

/**
 * 测试用 Playwright CLI，只实现插件需要的 `test <specs> --config=... --reporter=json`。
 *
 * 插件用最小 env 启动子进程，无法注入环境变量；测试把 `fake-playwright.json` 写到
 * spec 目录（也就是本进程 cwd）：`{ fail: true, traceFile: '/tmp/x' }`。
 */
let control = {}
try {
  control = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'fake-playwright.json'), 'utf8'))
} catch {
  control = {}
}

const specs = process.argv
  .slice(2)
  .filter((arg) => arg.endsWith('.spec.ts') || arg.endsWith('.spec.js'))
const failed = control.fail === true

if (control.traceFile) {
  fs.appendFileSync(
    control.traceFile,
    `${JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) })}\n`,
  )
}

const suites = specs.map((spec) => ({
  title: path.basename(spec),
  file: spec,
  specs: [
    {
      title: 'run-001 示例列表',
      ok: !failed,
      tests: [{ results: [{ status: failed ? 'failed' : 'passed', duration: 1200 }] }],
    },
    {
      title: 'run-004 示例日志',
      ok: true,
      tests: [{ results: [{ status: 'passed', duration: 800 }] }],
    },
  ],
}))

const report = {
  suites,
  stats: { expected: specs.length * 2, unexpected: failed ? 1 : 0, skipped: 0 },
}

process.stdout.write(JSON.stringify(report))
process.stderr.write('[fake-playwright] done\n')
process.exitCode = failed ? 1 : 0
