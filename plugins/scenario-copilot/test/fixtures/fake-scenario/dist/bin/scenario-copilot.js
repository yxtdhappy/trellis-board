#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 测试用 scenario-copilot CLI。`outline --json` 与 `pipeline` 两个入口都支持。
 *
 * 插件进程以最小 env 启动、且把 env 再传给 CLI，所以测试参数不能走环境变量；
 * 改为读包根目录的 `control.json`（测试把它和本文件复制进临时 scenarioRoot）：
 * - workDir：trace.jsonl / 计数文件 / state.json 的目录（插件 outputRoot）
 * - llm：ok | 429 | 429-once | 429-twice（按调用顺序）
 * - sleepMs：启动后先等待（构造并发/排队）
 * - fail / coverage / selectorWarnings：pipeline 结果分支
 * - coverageRatio / coverageBasis：覆盖率数值与口径（`executed` | `static`）
 * - scriptHash / seedHash / registryHash / mutatedReadOnly：Phase 5 门禁证据（同时写进 run report）
 * - failures：结果行与 run report 里的失败分类（`[{testTitle, category, owner}]`）
 * - heal：插件侧的 heal 统计（`{applied, skipped, rejected, patches: [{path, reason}]}`），
 *   只在结果行上报（core 目前不写进状态文件/run report）
 * - failOutput：追加写到 stderr 的行，模拟 CLI 硬失败输出（如 `Snapshot too sparse`）
 * - exitCode：pipeline 成功时的退出码覆盖
 * - qualityBlock：结构化质量阻断（如 `{code:'SYNTAX_ERROR', message, reasons}`），
 *   同时写进 run report 与结果行（与 core 坏脚本语法门的契约一致）
 */
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')

function readControl() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'control.json'), 'utf8'))
  } catch {
    return {}
  }
}

const control = readControl()
const dir = control.workDir || ''
const command = process.argv[2] || ''
const mode = control.llm || 'ok'
const sleepMs = Number(control.sleepMs) || 0

function trace(event, extra = {}) {
  if (!dir) return
  fs.appendFileSync(
    path.join(dir, 'trace.jsonl'),
    `${JSON.stringify({
      event,
      command,
      args: process.argv.slice(2),
      pid: process.pid,
      // 插件传给 CLI 的 canonical 开关：测试据此断言真实 spawn env（而非纯函数返回值）。
      canonicalPack: process.env.MOM_CANONICAL_PACK,
      canonicalHelpers: process.env.MOM_CANONICAL_HELPERS,
      // 数据隔离：插件只透传 fixtures 路径与开关，播种由 core 负责。
      fixtures: process.env.MOM_FIXTURES || '',
      allowFixtureScripts: process.env.MOM_ALLOW_FIXTURE_SCRIPTS || '',
      // fixture 鉴权：模板用 {{env.MOM_TOKEN}} 调后端，插件负责把它注入 spawn env。
      fixtureToken: process.env.MOM_TOKEN || '',
      at: Date.now(),
      ...extra,
    })}\n`,
  )
}

function counter(name) {
  if (!dir) return 1
  const file = path.join(dir, `${name}.count`)
  let value = 0
  try {
    value = Number(fs.readFileSync(file, 'utf8')) || 0
  } catch {
    value = 0
  }
  value += 1
  fs.writeFileSync(file, String(value))
  return value
}

/** 并发峰值：每次启动写一个 running-<pid> 标记，取同时存在的最大数。 */
function trackRunning() {
  if (!dir) return () => {}
  const file = path.join(dir, `running-${process.pid}`)
  fs.writeFileSync(file, '1')
  const concurrent = fs.readdirSync(dir).filter((name) => name.startsWith('running-')).length
  const peakFile = path.join(dir, 'peak')
  let peak = 0
  try {
    peak = Number(fs.readFileSync(peakFile, 'utf8')) || 0
  } catch {
    peak = 0
  }
  if (concurrent > peak) fs.writeFileSync(peakFile, String(concurrent))
  return () => {
    try {
      fs.rmSync(file, { force: true })
    } catch {
      // 已被清理。
    }
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
  const done = trackRunning()
  try {
    if (sleepMs > 0) await sleep(sleepMs)
    const attempt = counter(`llm-${command}`)
    trace('start', { attempt })
    let effective = mode
    if (mode === '429-once') effective = attempt === 1 ? '429' : 'ok'
    else if (mode === '429-twice') effective = attempt <= 2 ? '429' : 'ok'
    if (effective === '429') {
      process.stderr.write('LLM request failed (HTTP 429): rate limit exceeded, retrying in 1s\n')
      trace('rate-limited', { attempt })
      process.exitCode = 1
      return
    }

    if (command === 'outline') {
      const cases = Number(control.cases) || 3
      process.stdout.write(
        `${JSON.stringify({
          title: '假大纲',
          content: '# 假大纲\n\n## 覆盖映射\n\n### CASE-001 示例\n\n1. 打开页面\n',
          cases,
          steps: cases * 2,
          warnings: [],
        })}\n`,
      )
      trace('done', { attempt })
      process.exitCode = 0
      return
    }

    const statePath = path.join(dir || process.cwd(), 'state.json')
    const coveragePassed = control.coverage !== 'fail'
    const coverageRatio = Number.isFinite(Number(control.coverageRatio))
      ? Number(control.coverageRatio)
      : coveragePassed
        ? 0.96
        : 0.57
    const coverageBasis = control.coverageBasis === 'static' ? 'static' : 'executed'
    fs.writeFileSync(
      statePath,
      `${JSON.stringify({
        version: 1,
        coverage: {
          ratio: coverageRatio,
          passed: coveragePassed,
          matched: coveragePassed ? 48 : 44,
          partial: coveragePassed ? 2 : 23,
          missing: coveragePassed ? 0 : 30,
          placeholder: 0,
          assertions: 10,
        },
      })}\n`,
    )
    process.stdout.write('Coverage Ratio: 96.0% | Matched: 48/50\n')
    if (control.selectorWarnings === true) {
      process.stderr.write(
        '[ScenarioGenerator] Selector contract warnings:\nline 12 [exact-name-on-weint-operation] 需要 role 限定\n',
      )
    }
    const failed = control.fail === true
    // Phase 5 证据：run report 里的 scriptHash / coverage.basis / failures 是门禁的唯一机器可读来源。
    const reportPath = path.join(dir || process.cwd(), 'run-report.json')
    const failures = Array.isArray(control.failures)
      ? control.failures
      : failed
        ? [{ testTitle: 'CASE-001 示例', category: 'PRODUCT_BUG', owner: 'product' }]
        : []
    const fixtures =
      control.fixtures && typeof control.fixtures === 'object'
        ? control.fixtures
        : control.seedHash || control.registryHash || control.fixtures === true
        ? {
            prefix: 'sc',
            runId: `run-${attempt}`,
            seedHash: control.seedHash || 'aaaa1111bbbb2222',
            registryHash: control.registryHash || 'registry-static',
            entityCount: 3,
            cleanup: 'always',
            mutatedReadOnly: Array.isArray(control.mutatedReadOnly) ? control.mutatedReadOnly : [],
          }
        : null
    const scriptHash = control.scriptHash || 'script-static-0001'
    const qualityBlock =
      control.qualityBlock && typeof control.qualityBlock === 'object' ? control.qualityBlock : null
    fs.writeFileSync(
      reportPath,
      `${JSON.stringify(
        {
          version: 1,
          generatedAt: new Date().toISOString(),
          scenarioTitle: '假场景',
          stage: 'executed',
          success: !failed,
          scriptHash,
          coverage: { ratio: coverageRatio, passed: coveragePassed, basis: coverageBasis },
          failedTests: failed ? ['CASE-001 示例'] : [],
          failures,
          qualityBlock,
          ...(fixtures ? { fixtures } : {}),
        },
        null,
        2,
      )}\n`,
    )
    const result = {
      success: !failed,
      resumed: process.argv.includes('--resume'),
      stoppedAfter: 'execute',
      failedTests: failed ? ['CASE-001 示例'] : [],
      caseResults: Array.isArray(control.caseResults)
        ? control.caseResults
        : [{ title: 'CASE-001 示例', status: failed ? 'failed' : 'passed' }],
      statePath,
      snapshotPath: null,
      runReportPath: reportPath,
      scriptPath: null,
      coveragePassed,
      coverageBasis,
      placeholderSteps: 0,
      assertionCount: 10,
      hollowCases: Array.isArray(control.hollowCases) ? control.hollowCases : [],
      failures,
      fixtures,
      // 坏脚本语法门：与 run report 同一个结构化阻断，无阻断时为 null。
      qualityBlock,
      // heal 只在结果行里上报：插件没有其他机器可读来源（见插件 readHealResult）。
      ...(control.heal ? { heal: control.heal } : {}),
    }
    process.stdout.write(`[scenario-copilot] result: ${JSON.stringify(result)}\n`)
    if (Array.isArray(control.failOutput)) {
      for (const line of control.failOutput) process.stderr.write(`${line}\n`)
    }
    trace('done', { attempt, failed })
    process.exitCode = failed ? 1 : Number(control.exitCode || 0)
  } finally {
    done()
  }
}

void main()
