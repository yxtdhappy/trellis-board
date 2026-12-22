import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 测试夹具：假 scenario-copilot CLI、假 Playwright、8 份 curated 大纲与 2 个 curated spec。 */
const HERE = path.dirname(fileURLToPath(import.meta.url))

export const FAKE_SCENARIO_ROOT = path.join(HERE, 'fake-scenario')
export const FAKE_PLAYWRIGHT_BIN = path.join(HERE, 'fake-playwright', 'cli.js')

export const CURATED_OUTLINES = [
  'run-001-示例列表.md',
  'run-002-示例策略.md',
  'run-003-示例详情.md',
  'run-004-示例日志.md',
  'run-005-字段对应.md',
  'run-006-数据接入.md',
  'run-007-权限配置.md',
  'run-008-发布流程.md',
]
export const CURATED_SPECS = ['app-curated.spec.ts', 'app-result-code.spec.ts']

const OUTLINE_BODY = (name) =>
  `# ${name}\n\n> **覆盖映射**\n\n- 列表页 → CASE-001\n\n### CASE-001 列表查看\n\n1. 打开页面\n`
const GENERATED_OUTLINE = '# 生成大纲\n\n### CASE-001 生成用例\n\n1. 打开页面\n'
// curated spec 当前把地址与凭据写死（审计 R3），预检据此给出 specEnvWarning。
const SPEC_BODY =
  "const BASE = 'https://app.example.test/#/'\n" +
  "await page.getByLabel('用户名').first().fill('demo-user')\n"

/**
 * 写一份最小 curated 工程；`outlines`/`specs` 可截断，用来构造缺文件场景。
 */
export function writeAppTree(
  dir,
  { outlines = CURATED_OUTLINES.length, specs = 2, specBody } = {},
) {
  const outlinesDir = path.join(dir, 'outlines')
  const specDir = path.join(dir, 'specs')
  fs.mkdirSync(outlinesDir, { recursive: true })
  fs.mkdirSync(specDir, { recursive: true })
  const outlineNames = CURATED_OUTLINES.slice(0, outlines)
  for (const name of outlineNames) {
    fs.writeFileSync(path.join(outlinesDir, name), OUTLINE_BODY(name), 'utf8')
  }
  fs.writeFileSync(path.join(outlinesDir, 'outline-a.md'), GENERATED_OUTLINE, 'utf8')
  fs.writeFileSync(
    path.join(specDir, 'playwright.config.ts'),
    'export default { testDir: "." }\n',
    'utf8',
  )
  const specNames = CURATED_SPECS.slice(0, specs)
  for (const name of specNames) {
    fs.writeFileSync(path.join(specDir, name), specBody ?? SPEC_BODY, 'utf8')
  }
  return { outlinesDir, specDir, outlineNames, specNames }
}

/**
 * 把假 scenario-copilot 复制进临时 scenarioRoot，并写 `control.json`（见该 fixture 的注释）。
 * 返回的 `workDir` 同时作为插件 outputRoot，让状态文件落在覆盖率白名单内。
 */
export function writeFakeScenario(dir, control = {}) {
  // 目录形状对齐 `<project>/packages/scenario-copilot`：插件用 `../..` 推 momRoot，
  // 且会往那里链 workspace/node_modules，所以 project 下必须有 node_modules。
  const root = path.join(dir, 'project', 'packages', 'scenario-copilot')
  const binDir = path.join(root, 'dist', 'bin')
  fs.mkdirSync(path.join(dir, 'project', 'node_modules'), { recursive: true })
  fs.mkdirSync(binDir, { recursive: true })
  fs.copyFileSync(
    path.join(FAKE_SCENARIO_ROOT, 'dist', 'bin', 'scenario-copilot.js'),
    path.join(binDir, 'scenario-copilot.js'),
  )
  const workDir = control.workDir || path.join(dir, 'out')
  fs.mkdirSync(workDir, { recursive: true })
  fs.writeFileSync(
    path.join(root, 'control.json'),
    JSON.stringify({ ...control, workDir }, null, 2),
    'utf8',
  )
  return { root, workDir, traceFile: path.join(workDir, 'trace.jsonl') }
}

/** 假 Playwright 从 spec 目录（spawn cwd）读控制文件。 */
export function writePlaywrightControl(specDir, control = {}) {
  const traceFile = control.traceFile || path.join(specDir, 'playwright-trace.jsonl')
  fs.writeFileSync(
    path.join(specDir, 'fake-playwright.json'),
    JSON.stringify({ ...control, traceFile }, null, 2),
    'utf8',
  )
  return { traceFile }
}

export function appConfig({
  dir,
  outlinesDir,
  specDir,
  outlineNames,
  specNames,
  fake = null,
  overrides = {},
}) {
  return {
    scenarioRoot: fake?.root ?? FAKE_SCENARIO_ROOT,
    outlinesDir,
    defaultOutline: 'outline-a.md',
    outputRoot: fake?.workDir ?? path.join(dir, 'out'),
    workspaceDir: path.join(dir, 'ws'),
    curatedSpecDir: specDir,
    playwrightBin: FAKE_PLAYWRIGHT_BIN,
    curatedOutlines: outlineNames,
    curatedSpecs: specNames,
    targetUrl: 'https://app.example.test/#/',
    username: 'demo-user',
    password: 'test-password',
    orgName: '演示组织',
    maxConcurrentGenerations: 1,
    generationRetryAttempts: 3,
    generationRetryBaseMs: 1000,
    llmRetries: 1,
    ...overrides,
  }
}
