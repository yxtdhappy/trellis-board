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
// skipped: 模拟 Generator 落盘 test.fixme 后，Playwright 对 skipped spec 仍报 ok=true。
// skipFiles 可按文件名只跳过部分 spec（覆盖「passed + skipped 混合」场景）。
const skipFiles = new Set(
  (Array.isArray(control.skipFiles) ? control.skipFiles : []).map((name) => String(name)),
)

if (control.traceFile) {
  fs.appendFileSync(
    control.traceFile,
    `${JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) })}\n`,
  )
}

const suites = specs.map((spec) => {
  // test.fixme 是以整个 spec 文件为单位的：跳过时文件里每条用例都 skipped。
  const skipped = control.skipped === true || skipFiles.has(path.basename(spec))
  const statusOf = (failedHere) =>
    skipped ? 'skipped' : failed && failedHere ? 'failed' : 'passed'
  const durationOf = (failedHere) => (skipped ? 0 : failed && failedHere ? 1200 : 800)
  return {
    title: path.basename(spec),
    file: spec,
    specs: [
      {
        title: 'run-001 示例列表',
        ok: !(failed && !skipped),
        tests: [
          {
            results: [
              {
                status: statusOf(true),
                duration: durationOf(true),
                ...(statusOf(true) === 'failed'
                  ? { error: { message: 'expect(received).toBe(expected)' } }
                  : {}),
              },
            ],
          },
        ],
      },
      {
        title: 'run-004 示例日志',
        ok: true,
        tests: [{ results: [{ status: statusOf(false), duration: durationOf(false) }] }],
      },
    ],
  }
})

const skippedSpecs = specs.filter(
  (spec) => control.skipped === true || skipFiles.has(path.basename(spec)),
).length

const report = {
  suites,
  stats: {
    expected: specs.length * 2 - skippedSpecs * 2,
    unexpected: failed ? skippedSpecs === specs.length ? 0 : specs.length : 0,
    skipped: skippedSpecs * 2,
  },
}

process.stdout.write(JSON.stringify(report))
process.stderr.write('[fake-playwright] done\n')
process.exitCode = failed ? 1 : 0
