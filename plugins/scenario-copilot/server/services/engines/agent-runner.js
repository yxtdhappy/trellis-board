/**
 * agent-mcp 引擎运行时编排（Planner / Generator / Healer + Playwright 验收 + 固化）。
 *
 * 从 scenario.js 拆出：不感知队列持久化/HTTP 路由/门禁策略存储细节，仅通过注入的
 * 回调写回运行状态、日志与 curated 验收记录。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  buildCuratedCommand,
  computeSeedHash,
  parsePlaywrightJson,
  playwrightConfigOf,
  resolvePlaywrightBin,
} from '../curated.js'
import {
  buildBatchGeneratorPrompt,
  buildGeneratorPrompt,
  buildHealerPrompt,
  buildPlannerPrompt,
  checkPrdCoverage,
  computeBatchTimeoutMs,
  createAgentMcpEngine,
  groupCasesByAc,
  outlineExplorationNotes,
  outlineSeedNotes,
  parseBatchGeneratorOutcome,
  parseGeneratorOutcome,
  parseHealOutcome,
  parsePlanCases,
} from './agent-mcp.js'
import { auditSpecSource, auditSpecSources, summarizeSpecAudit } from '../spec-audit.js'

/** 从 CASE-NNN 提取序号，未知格式时回落到在完整大纲中的 1-based 顺序。 */
function caseNumberOf(caseId, fallbackIndex) {
  const matched = /CASE-(\d+)/i.exec(String(caseId || ''))
  if (matched) {
    const value = Number(matched[1])
    if (Number.isInteger(value) && value > 0) return value
  }
  return fallbackIndex
}

function caseFingerprint(item) {
  return createHash('sha256')
    .update(`${String(item?.id || '')}\n${String(item?.title || '')}\n${String(item?.body || '')}`)
    .digest('hex')
    .slice(0, 12)
}

/**
 * 从已固化的 spec 文件识别 blocked 终态（PRODUCT_BUG / PRECONDITION_UNMET）。
 * RESUME 复用 spec 时若不回读，blocked 状态与 PRODUCT_BUG 证据会从 run.failures 里丢失，
 * gate 就只能看到「覆盖率未达阈值」，看不到真正的 open-product-bug。
 */
function blockedOutcomeOfSpec(specPath) {
  try {
    const source = fs.readFileSync(specPath, 'utf8')
    const call = /test\.fixme\(\s*(['"`])([\s\S]*?)\1/.exec(source)
    if (!call) return null
    const title = call[2]
    const bug = /PRODUCT_BUG:?\s*([^'"`\n]*)/i.exec(title)
    if (bug) return { outcome: 'product-bug', reason: String(bug[1] || '').trim() || 'PRODUCT_BUG' }
    const pre = /PRECONDITION_UNMET:?\s*([^'"`\n]*)/i.exec(title)
    if (pre) {
      return { outcome: 'precondition-unmet', reason: String(pre[1] || '').trim() || 'PRECONDITION_UNMET' }
    }
    return null
  } catch {
    return null
  }
}

function readSpecSource(specPath) {
  try {
    return fs.readFileSync(specPath, 'utf8')
  } catch {
    return ''
  }
}

/**
 * 同目录已落盘的非 fixme spec 里，取第一个 `test(` 之前的部分（import / 定位器 / helper）作参考，
 * 让后续 Generator 直接复用页面定位与清理写法，不再每个 CASE 从零摸索。
 */
function extractSiblingReference(caseDir, excludePaths = []) {
  try {
    const excluded = new Set(excludePaths.map((item) => path.resolve(String(item || ''))))
    const files = fs
      .readdirSync(caseDir)
      .filter((name) => /^CASE-\d+\.spec\.ts$/i.test(name))
      .sort()
    for (const name of files) {
      const full = path.join(caseDir, name)
      if (excluded.has(path.resolve(full))) continue
      const source = readSpecSource(full)
      if (!source.trim() || /test\.fixme\(/.test(source)) continue
      const marker = /^\s*test(?:\.describe)?\s*\(/m.exec(source)
      if (!marker) continue
      const head = source.slice(0, marker.index).split('\n').slice(0, 80).join('\n').trim()
      if (head) return head.slice(0, 2500)
    }
  } catch {
    // 参考只是提示增强，读盘失败不影响生成。
  }
  return ''
}

function caseHashesPath(caseDir) {
  return path.join(caseDir, '.case-hashes.json')
}

function readCaseHashes(caseDir) {
  try {
    const file = caseHashesPath(caseDir)
    if (!fs.existsSync(file)) return {}
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeCaseHashes(caseDir, hashes) {
  try {
    fs.mkdirSync(caseDir, { recursive: true })
    fs.writeFileSync(caseHashesPath(caseDir), `${JSON.stringify(hashes, null, 2)}\n`, 'utf8')
  } catch {
    // 忽略哈希索引落盘失败，不阻塞主流程
  }
}

export function createAgentRunner({
  ctx,
  config,
  runs,
  children,
  generationQueue,
  gateBook,
  workspaceDir,
  outputRoot,
  outlineDirOf,
  outlineStem,
  slugify,
  testVersionStamp,
  text,
  tail,
  taskNumbers,
  requirementNumbers,
  bindingStorageKey,
  appendLog,
  finish,
  persist,
  prune,
  curatedEnv,
  gateSnapshotFor,
  withRunReport,
  saveOutline,
  recomputeRunQuality,
}) {
  /** 把 Playwright 失败结果回写到 casePlan.cases，供后续 only-failed 精确识别。 */
  function syncFailedCaseStates(run, parsed) {
    if (!parsed) return
    const failedResults = (parsed.caseResults || []).filter(
      (item) => item.status === 'failed' || item.status === 'timedOut',
    )
    if (!failedResults.length) return
    for (const entry of run.casePlan?.cases || []) {
      if (entry.status !== 'automatable') continue
      const upperId = String(entry.id || '').toUpperCase()
      const specBase = entry.specPath ? path.basename(entry.specPath).toLowerCase() : ''
      const matched = failedResults.find((result) => {
        const title = String(result.title || '')
        const file = String(result.file || '').toLowerCase()
        if (upperId && new RegExp(`\\b${upperId}\\b`, 'i').test(title)) return true
        return Boolean(
          specBase &&
            (file.endsWith(`/${specBase}`) ||
              file === specBase ||
              title.toLowerCase().includes(specBase)),
        )
      })
      if (matched) {
        updateCasePlan(run, entry.id, {
          state: 'failed',
          error: text(matched.error) || text(entry.error) || 'Playwright 验收未通过',
        })
      }
    }
  }
  function acpDispatchCall(method, params) {
    return ctx.capabilities.call('acp.dispatch', method, params, { timeoutMs: 120_000 })
  }

  let agentEngineInstance = null

  function agentEngine() {
    if (agentEngineInstance) return agentEngineInstance
    agentEngineInstance = createAgentMcpEngine({
      call: acpDispatchCall,
      config,
      onRunStarted: ({ runId, label, cwd }) => {
        ctx.log.info('scenario-copilot 启动 Agent 会话', { runId, label, cwd })
      },
    })
    return agentEngineInstance
  }

  function agentE2eDir() {
    return path.resolve(workspaceDir(), text(config.agentE2eDir) || 'tests/e2e')
  }

  function agentSeedPath() {
    const configured = text(config.agentSeedSpec)
    if (configured) return path.resolve(configured)
    const candidate = path.join(agentE2eDir(), 'seed.spec.ts')
    return fs.existsSync(candidate) ? candidate : ''
  }

  function buildAgentEnv(targetUrl) {
    const env = {
      MOM_TARGET_URL: text(targetUrl),
      MOM_USERNAME: text(config.username),
      MOM_PASSWORD: text(config.password),
      MOM_ORG_NAME: text(config.orgName),
    }
    if (text(config.storageState)) env.MOM_STORAGE_STATE = path.resolve(text(config.storageState))
    return env
  }

  function relativeGlob(cwd, target) {
    const relative = path.relative(cwd, target).split(path.sep).join('/')
    return relative.startsWith('..') ? '' : relative
  }

  /** 路径必须落在 root 之内（防止配置/输入把写入引到仓库外）。 */
  function withinDir(root, target) {
    const base = path.resolve(root)
    const resolved = path.resolve(target)
    return resolved === base || resolved.startsWith(`${base}${path.sep}`)
  }

  function planOfOutline(content) {
    const cases = parsePlanCases(content)
    return {
      cases,
      plan: {
        total: cases.length,
        automatable: cases.filter((item) => item.status === 'automatable').length,
        manual: cases.filter((item) => item.status === 'manual').length,
        unsupported: cases.filter((item) => item.status === 'unsupported').length,
        annotated: cases.filter((item) => item.annotated).length,
      },
    }
  }

  async function startAgentRun({
    subject,
    task,
    binding,
    outlineName,
    outlinePath,
    outlineValidation,
    targetUrl,
    input,
  }) {
    const outlineContent = fs.readFileSync(outlinePath, 'utf8')
    const { cases, plan } = planOfOutline(outlineContent)
    if (plan.automatable === 0) {
      throw ctx.error(2017, '大纲没有可自动化的 CASE（automatable），无法启动生成', {
        outline: outlineName,
        annotations: plan,
      })
    }
    const numbers =
      subject.kind === 'trellis'
        ? taskNumbers(task, subject.taskKey)
        : requirementNumbers(subject)
    const generation = Number(binding.testGeneration || 0) + 1
    const version = `v${generation}`
    const nameParts = [numbers.witops, numbers.trellis].filter(Boolean)
    const testVersion = `${slugify(nameParts.join('')).slice(0, 80)}-${testVersionStamp()}-${version}`
    const repoRoot = workspaceDir()
    const e2eDir = agentE2eDir()
    if (!withinDir(repoRoot, e2eDir)) {
      throw ctx.error(2018, `agent-mcp 的 e2e 目录必须位于工作目录内：${e2eDir}`)
    }
    const featureSlug = slugify(outlineStem(outlineName))
    const caseDir = path.join(e2eDir, featureSlug)
    const noRun = input.noRun === true
    const stage = ['generate', 'execute'].includes(text(input.stage))
      ? text(input.stage)
      : 'execute'
    const onlyCasesSet =
      Array.isArray(input.onlyCases) && input.onlyCases.length > 0
        ? new Set(input.onlyCases.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))
        : null
    const failedIdsSet =
      input.onlyFailed && Array.isArray(input.failedCaseIds) && input.failedCaseIds.length > 0
        ? new Set(input.failedCaseIds.map((id) => String(id).toUpperCase()))
        : null
    if (input.onlyFailed && !failedIdsSet) {
      throw ctx.error(2013, '未能从失败记录中匹配到具体的 CASE 编号，无法仅重跑失败用例')
    }
    const savedHashes = readCaseHashes(caseDir)
    const reuseOnly = Boolean(input.resume && stage === 'execute' && !onlyCasesSet && !input.onlyFailed)
    // 复用的 spec 若已按 test.fixme(PRODUCT_BUG/PRECONDITION_UNMET) 固化，必须恢复 blocked 状态与失败证据，
    // 否则 run.failures 为空，gate 会误报「覆盖率未达阈值」而不是 open-product-bug。
    const recoveredFailures = []
    const casePlan = cases.map((item, idx) => {
      const specPath =
        item.status === 'automatable' ? path.join(caseDir, `${slugify(item.id)}.spec.ts`) : ''
      const hash = item.status === 'automatable' ? caseFingerprint(item) : ''
      let state =
        item.status === 'automatable'
          ? 'pending'
          : item.status === 'manual'
            ? 'manual'
            : 'unsupported'
      let error = ''
      if (item.status === 'automatable') {
        const specExists = fs.existsSync(specPath) && fs.statSync(specPath).size > 0
        const recordedHash = text(savedHashes[item.id])
        const specFresh = specExists && (!recordedHash || recordedHash === hash)
        const caseNum = caseNumberOf(item.id, idx + 1)
        let shouldGenerate = true
        if (reuseOnly) {
          shouldGenerate = !specFresh
        } else if (onlyCasesSet) {
          shouldGenerate = onlyCasesSet.has(caseNum) || !specFresh
        } else if (failedIdsSet) {
          shouldGenerate = failedIdsSet.has(item.id.toUpperCase()) || !specFresh
        }
        if (!shouldGenerate) {
          const blocked = blockedOutcomeOfSpec(specPath)
          if (blocked) {
            state = 'blocked'
            error = blocked.reason
            if (blocked.outcome === 'product-bug') {
              recoveredFailures.push({
                testTitle: `${item.id} ${item.title}`.trim(),
                category: 'PRODUCT_BUG',
                owner: 'product',
                reason: blocked.reason,
                stepId: item.id,
                errorMessage: blocked.reason,
                hasTrace: false,
                hasErrorContext: false,
                lastPass: '',
              })
            }
          } else {
            state = 'reused'
          }
        }
      }
      return {
        id: item.id,
        title: item.title,
        status: item.status,
        state,
        specPath,
        hash,
        attempts: 0,
        error,
      }
    })
    const id = `sc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const run = {
      id,
      kind: 'generated',
      engine: 'agent-mcp',
      groupId: text(input.groupId),
      regressionName: text(input.regressionName),
      status: 'queued',
      subject,
      subjectKey: subject.key,
      requirementId: subject.requirementId || '',
      requirementCode: subject.requirementCode || '',
      taskKey: subject.taskKey || '',
      taskTitle: subject.title,
      outline: outlineName,
      witopsTaskNo: numbers.witops,
      trellisTaskNo: numbers.trellis,
      testVersion,
      testGeneration: generation,
      stateKey: `${subject.key}::${outlineName}`,
      stage,
      paused: false,
      nextStage: '',
      resumed: false,
      failedTests: [],
      caseResults: [],
      failures: recoveredFailures,
      outlineWarnings: outlineValidation.warnings,
      outlineIssues: outlineValidation.issues,
      fixtures: null,
      qualityBlock: null,
      statePath: '',
      input: {
        taskKey: subject.kind === 'trellis' ? subject.taskKey : '',
        requirementId: subject.kind === 'requirement' ? subject.requirementId : '',
        requirementCode: subject.kind === 'requirement' ? subject.requirementCode : '',
        outline: outlineName,
        targetUrl,
        orgName: text(input.orgName) || config.orgName,
        noRun,
        engine: 'agent-mcp',
        // run 级并发/批量参数必须随 input 落盘：launchAgentRun 读的是 run.input，
        // 不记录的话 POST /runs 传 caseConcurrency/batchSize 会被静默丢弃。
        ...(Number(input.caseConcurrency) > 0
          ? { caseConcurrency: Math.max(1, Math.min(4, Math.round(Number(input.caseConcurrency)))) }
          : {}),
        ...(Number(input.batchSize) > 0
          ? { batchSize: Math.max(1, Math.min(6, Math.round(Number(input.batchSize)))) }
          : {}),
        ...(Array.isArray(input.onlyCases) && input.onlyCases.length ? { onlyCases: input.onlyCases } : {}),
        fixturesPath: text(config.fixturesPath) ? path.resolve(config.fixturesPath) : '',
      },
      targetUrl,
      noRun,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
      exitCode: null,
      scriptPath: caseDir,
      error: null,
      logs: '',
      attempt: 0,
      activeAcpRunId: '',
      agentRunIds: [],
      casePlan: { ...plan, cases: casePlan },
      solidify: { state: 'pending', curatedRunId: '', cases: [] },
      plan: {
        engine: 'agent-mcp',
        repoRoot,
        e2eDir,
        outlinePath,
        targetUrl,
        seedPath: agentSeedPath(),
        outlineName,
      },
    }
    runs.set(id, run)
    prune()
    await ctx.store
      .set(`binding:${bindingStorageKey(subject)}`, {
        targetUrl,
        outline: outlineName,
        testGeneration: generation,
        testVersion,
        scriptPath: caseDir,
        updatedAt: new Date().toISOString(),
      })
      .catch(() => {})
    generationQueue.enqueue({
      id,
      kind: 'pipeline',
      label: `${numbers.witops}-${outlineName}`,
      start: () => launchAgentRun(run),
      maxAttempts: 1,
    })
    persist()
    return run
  }

  /** 为 agent-mcp 运行计算 seedHash（基于 seed.spec.ts 与可选 fixtures.json 内容），支撑 gateRequireSeedHash 默认门禁。 */
  function computeAgentSeedHash({ seedPath = '', fixturesPath = '' } = {}) {
    return computeSeedHash([text(seedPath), text(fixturesPath)])
  }

  function updateCasePlan(run, caseId, patch) {
    const entry = (run.casePlan?.cases || []).find((item) => item.id === caseId)
    if (entry) Object.assign(entry, patch)
    persist()
  }

  function writeAgentState(run, { totalCases, passedCases, skippedCases = 0 }) {
    // skipped 来自 Generator 已取证并落 test.fixme 的 blocked 用例（PRODUCT_BUG / PRECONDITION_UNMET）：
    // 它们不是「未覆盖的验收点」，不该拉低覆盖率；真正的阻断由 gate 的 open-product-bug 原因给出。
    const skipped = Math.max(0, Math.min(Number(skippedCases) || 0, Number(totalCases) || 0))
    const effectiveTotal = Math.max(0, (Number(totalCases) || 0) - skipped)
    const ratio = effectiveTotal > 0 ? passedCases / effectiveTotal : 0
    const rawThreshold = Number(config.gateGeneratedRatio)
    const threshold = Number.isFinite(rawThreshold) ? Math.max(0, Math.min(1, rawThreshold)) : 0.7
    const file = path.join(outputRoot(), `agent-state-${run.id}.json`)
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(
        file,
        `${JSON.stringify(
          {
            version: 1,
            engine: 'agent-mcp',
            coverage: {
              ratio,
              threshold,
              passed: effectiveTotal > 0 && ratio + 1e-9 >= threshold,
              matched: passedCases,
              partial: 0,
              missing: Math.max(0, effectiveTotal - passedCases),
              skipped,
              placeholder: 0,
              assertions: passedCases,
            },
          },
          null,
          2,
        )}\n`,
        'utf8',
      )
    } catch {
      return ''
    }
    return file
  }

  /** 用 Playwright 跑指定 spec，解析 JSON reporter 结果（agent 通道与 healed 验收共用）。 */
  function runPlaywrightSpecs(run, { specs, cwd }) {
    return new Promise((resolve) => {
      const resolved = resolvePlaywrightBin({
        configured: text(config.playwrightBin),
        specDir: cwd,
      })
      if (!resolved.bin) {
        appendLog(run, '\n[scenario-copilot] 未找到 Playwright，跳过验收执行\n')
        resolve({ ok: false, skipped: true, parsed: null })
        return
      }
      const command = buildCuratedCommand({
        bin: resolved.bin,
        specDir: cwd,
        specs,
        configPath: playwrightConfigOf(cwd) || text(config.playwrightConfigPath),
      })
      appendLog(run, `$ ${[command.file, ...command.args].join(' ')}\n`)
      const child = spawn(command.file, command.args, {
        cwd: command.cwd,
        env: curatedEnv(run),
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      children.set(run.id, child)
      let timedOut = false
      const baseTimeout = Number(config.timeoutMs) || 300_000
      const acceptTimeoutMs = Math.min(
        60 * 60_000,
        Math.max(baseTimeout, (Array.isArray(specs) ? specs.length : 0) * 45_000),
      )
      const timer = setTimeout(() => {
        appendLog(run, `\n[scenario-copilot] 验收执行超时 ${acceptTimeoutMs}ms，终止进程\n`)
        timedOut = true
        child.kill('SIGTERM')
      }, acceptTimeoutMs)
      timer.unref?.()
      let stdout = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        stdout = tail(stdout + String(chunk))
        appendLog(run, chunk)
      })
      child.stderr.on('data', (chunk) => appendLog(run, chunk))
      const done = (code) => {
        clearTimeout(timer)
        children.delete(run.id)
        const parsed = parsePlaywrightJson(stdout)
        if (!parsed) {
          appendLog(run, '\n[scenario-copilot] 未能解析 Playwright JSON reporter 输出\n')
        }
        resolve({ ok: code === 0, skipped: false, timedOut, acceptTimeoutMs, parsed })
      }
      child.on('error', (error) => {
        appendLog(run, `\n[scenario-copilot] 验收执行启动失败: ${error.message}\n`)
        done(-1)
      })
      child.on('close', (code) => done(code))
    })
  }

  async function launchAgentRun(run) {
    const plan = run.plan || {}
    const engine = agentEngine()
    const repoRoot = text(plan.repoRoot) || workspaceDir()
    const e2eDir = text(plan.e2eDir) || agentE2eDir()
    const outline = fs.readFileSync(text(plan.outlinePath), 'utf8')
    const seedNotes = outlineSeedNotes(outline)
    const explorationNotes = outlineExplorationNotes(outline)
    const seedPath = text(plan.seedPath)
    const pwConfigPath = text(config.playwrightConfigPath) || playwrightConfigOf(e2eDir)
    const glob = relativeGlob(repoRoot, e2eDir)
    const pendingCases = (run.casePlan?.cases || []).filter((item) => item.state === 'pending')
    const cases = (run.casePlan?.cases || []).filter((item) => item.status === 'automatable')
    const caseDir = pendingCases[0]?.specPath
      ? path.dirname(pendingCases[0].specPath)
      : path.join(e2eDir, slugify(outlineStem(plan.outlineName || run.outline || 'cases')))
    const caseHashes = readCaseHashes(caseDir)
    const content = fs.existsSync(text(plan.outlinePath)) ? outline : ''
    const detailOf = (caseId) => {
      const match = parsePlanCases(content).find((item) => item.id === caseId)
      return match?.body || ''
    }
    run.agentRunIds = Array.isArray(run.agentRunIds) ? run.agentRunIds : []
    run.activeAcpRunIds = []
    run.activeAcpRunId = ''
    const rawConcurrency = Number(run.input?.caseConcurrency) || Number(config.agentCaseConcurrency) || 1
    const caseConcurrency = Math.max(1, Math.min(4, Math.round(rawConcurrency)))
    const rawBatchSize = Number(run.input?.batchSize) || Number(config.agentBatchSize) || 1
    const batchSize = Math.max(1, Math.min(6, Math.round(rawBatchSize)))
    const maxAttempts = Math.max(1, Number(config.agentMaxGenerateAttempts) || 1)

    function applyBlockedOutcome(item, outcome, reasonText) {
      const reason = reasonText || outcome
      updateCasePlan(run, item.id, { state: 'blocked', error: reason })
      if (outcome === 'product-bug') {
        const list = Array.isArray(run.failures) ? run.failures : []
        run.failures = [
          ...list.filter((entry) => entry.stepId !== item.id),
          {
            testTitle: `${item.id} ${item.title}`.trim(),
            category: 'PRODUCT_BUG',
            owner: 'product',
            reason,
            stepId: item.id,
            errorMessage: reason,
            hasTrace: false,
            hasErrorContext: false,
            lastPass: '',
          },
        ]
      }
    }

    async function runOneCase(item, { maxAttemptsOverride = 0 } = {}) {
      if (run.cancelRequested) return
      let succeeded = false
      const attemptLimit = maxAttemptsOverride > 0 ? maxAttemptsOverride : maxAttempts
      for (let attempt = 1; attempt <= attemptLimit && !succeeded; attempt += 1) {
        if (run.cancelRequested) return
        updateCasePlan(run, item.id, {
          state: 'generating',
          attempts: (item.attempts || 0) + 1,
          error: '',
        })
        fs.mkdirSync(path.dirname(item.specPath), { recursive: true })
        const relativeSpec = relativeGlob(repoRoot, item.specPath)
        let startedAcpId = ''
        let record = null
        try {
          const session = await engine.runSession({
            label: `${run.id}:${item.id}`,
            prompt: buildGeneratorPrompt({
              caseId: item.id,
              caseTitle: item.title,
              caseBody: detailOf(item.id),
              targetUrl: plan.targetUrl,
              seedPath,
              specPath: item.specPath,
              e2eDir: glob || e2eDir,
              seedNotes,
              explorationNotes,
              referenceSpec: extractSiblingReference(caseDir, [item.specPath]),
              attempt,
            }),
            cwd: repoRoot,
            allowedWriteGlobs: glob ? [`${glob}/**`, relativeSpec] : [],
            env: buildAgentEnv(plan.targetUrl),
            configPath: pwConfigPath,
            onRunStarted: ({ runId: acpRunId, label, cwd }) => {
              startedAcpId = acpRunId
              run.activeAcpRunId = acpRunId
              if (!run.activeAcpRunIds.includes(acpRunId)) run.activeAcpRunIds.push(acpRunId)
              run.agentRunIds.push(acpRunId)
              ctx.log.info('scenario-copilot 启动 Agent 会话', { runId: acpRunId, label, cwd })
            },
          })
          record = session.record
        } finally {
          if (startedAcpId) {
            run.activeAcpRunIds = run.activeAcpRunIds.filter((id) => id !== startedAcpId)
          }
          run.activeAcpRunId = run.activeAcpRunIds[run.activeAcpRunIds.length - 1] || ''
        }
        if (run.cancelRequested) return
        const exists = fs.existsSync(item.specPath) && fs.statSync(item.specPath).size > 0
        const genOutcome = parseGeneratorOutcome(record?.summary || '')
        const isEarlyBlocked =
          record?.status === 'succeeded' &&
          (genOutcome.outcome === 'product-bug' || genOutcome.outcome === 'precondition-unmet')
        appendLog(
          run,
          `\n[scenario-copilot] ${item.id} 生成会话 ${record?.status || 'unknown'}${
            isEarlyBlocked
              ? `（提前退出：${genOutcome.outcome}${genOutcome.reason ? ` · ${genOutcome.reason}` : ''}）`
              : exists
                ? '，spec 已落盘'
                : '，spec 未落盘'
          }\n`,
        )
        if (isEarlyBlocked) {
          applyBlockedOutcome(item, genOutcome.outcome, genOutcome.reason)
          break
        }
        if (record?.status === 'succeeded' && exists) {
          // 可配置的静态校验打回：spec 命中四类缺陷时不计为完成，直接进下一次 attempt 重生成。
          if (config.specAuditRegenerate === true) {
            const singleAudit = auditSpecSource(fs.readFileSync(item.specPath, 'utf8'), {
              file: path.basename(item.specPath),
            })
            if (singleAudit.length) {
              appendLog(
                run,
                `\n[scenario-copilot] ${item.id} 静态校验命中 ${singleAudit.length} 条，打回重生成：${summarizeSpecAudit(singleAudit)}\n`,
              )
              updateCasePlan(run, item.id, { error: summarizeSpecAudit(singleAudit) })
              continue
            }
          }
          succeeded = true
          if (item.hash) {
            caseHashes[item.id] = item.hash
            writeCaseHashes(caseDir, caseHashes)
          }
          updateCasePlan(run, item.id, { state: 'generated', error: '' })
        } else {
          updateCasePlan(run, item.id, {
            error: text(record?.error) || text(record?.status) || 'spec 未落盘',
          })
        }
      }
      if (!succeeded && item.state !== 'blocked') updateCasePlan(run, item.id, { state: 'failed' })
    }
    async function runCaseBatch(batch) {
      if (run.cancelRequested) return
      if (batch.cases.length === 1) {
        await runOneCase(batch.cases[0])
        return
      }
      for (const item of batch.cases) {
        updateCasePlan(run, item.id, {
          state: 'generating',
          attempts: (item.attempts || 0) + 1,
          error: '',
        })
        fs.mkdirSync(path.dirname(item.specPath), { recursive: true })
      }
      const relativeSpecs = batch.cases.map((item) => relativeGlob(repoRoot, item.specPath)).filter(Boolean)
      const allowedWriteGlobs = glob
        ? [...new Set([`${glob}/**`, ...relativeSpecs])]
        : relativeSpecs
      let startedAcpId = ''
      let record = null
      try {
        const session = await engine.runSession({
          label: `${run.id}:${batch.groupKey}:${batch.cases.map((c) => c.id).join(',')}`,
          prompt: buildBatchGeneratorPrompt({
            groupKey: batch.groupKey,
            items: batch.cases.map((item) => ({
              id: item.id,
              title: item.title,
              specPath: item.specPath,
              caseBody: detailOf(item.id),
            })),
            targetUrl: plan.targetUrl,
            seedPath,
            e2eDir: glob || e2eDir,
            seedNotes,
            explorationNotes,
            referenceSpec: extractSiblingReference(
              caseDir,
              batch.cases.map((item) => item.specPath),
            ),
          }),
          cwd: repoRoot,
          allowedWriteGlobs,
          timeoutMs: computeBatchTimeoutMs(
            Number(config.agentRunTimeoutMs) || 30 * 60_000,
            batch.cases.length,
          ),
          env: buildAgentEnv(plan.targetUrl),
          configPath: pwConfigPath,
          onRunStarted: ({ runId: acpRunId, label, cwd }) => {
            startedAcpId = acpRunId
            run.activeAcpRunId = acpRunId
            if (!run.activeAcpRunIds.includes(acpRunId)) run.activeAcpRunIds.push(acpRunId)
            run.agentRunIds.push(acpRunId)
            ctx.log.info('scenario-copilot 启动批量 Agent 会话', {
              runId: acpRunId,
              label,
              cwd,
              count: batch.cases.length,
            })
          },
        })
        record = session.record
      } finally {
        if (startedAcpId) {
          run.activeAcpRunIds = run.activeAcpRunIds.filter((id) => id !== startedAcpId)
        }
        run.activeAcpRunId = run.activeAcpRunIds[run.activeAcpRunIds.length - 1] || ''
      }
      if (run.cancelRequested) return

      const outcomeMap = parseBatchGeneratorOutcome(record?.summary || '')
      const missingForRetry = []
      for (const item of batch.cases) {
        const itemOutcome = outcomeMap.get(item.id.toUpperCase())
        const isBlocked =
          record?.status === 'succeeded' &&
          itemOutcome &&
          (itemOutcome.outcome === 'product-bug' || itemOutcome.outcome === 'precondition-unmet')
        if (isBlocked) {
          applyBlockedOutcome(item, itemOutcome.outcome, itemOutcome.reason)
          appendLog(
            run,
            `\n[scenario-copilot] ${item.id} 批量提前退出（${itemOutcome.outcome}${
              itemOutcome.reason ? ` · ${itemOutcome.reason}` : ''
            }）\n`,
          )
          continue
        }
        const exists = fs.existsSync(item.specPath) && fs.statSync(item.specPath).size > 0
        const sessionStatus = record?.status
        const salvageable = sessionStatus === 'succeeded' || sessionStatus === 'timeout'
        const specSource = exists && salvageable ? readSpecSource(item.specPath) : ''
        // 会话超时/汇总缺失时，已写盘的 test.fixme(PRODUCT_BUG|PRECONDITION_UNMET) spec 仍是合法的取证终态。
        const blockedInSpec = specSource ? blockedOutcomeOfSpec(item.specPath) : null
        if (blockedInSpec) {
          applyBlockedOutcome(item, blockedInSpec.outcome, blockedInSpec.reason)
          appendLog(
            run,
            `\n[scenario-copilot] ${item.id} 批量会话${sessionStatus}，从 spec 识别 blocked（${blockedInSpec.outcome}）\n`,
          )
          continue
        }
        const usable =
          exists &&
          (sessionStatus === 'succeeded' ||
            (sessionStatus === 'timeout' && /\btest\s*\(/.test(specSource)))
        if (usable && config.specAuditRegenerate === true) {
          const singleAudit = auditSpecSource(specSource, { file: path.basename(item.specPath) })
          if (singleAudit.length) {
            appendLog(
              run,
              `\n[scenario-copilot] ${item.id} 批量静态校验命中 ${singleAudit.length} 条，打回重生成：${summarizeSpecAudit(singleAudit)}\n`,
            )
            updateCasePlan(run, item.id, { error: summarizeSpecAudit(singleAudit) })
            missingForRetry.push(item)
            continue
          }
        }
        if (usable) {
          if (sessionStatus === 'timeout') {
            appendLog(
              run,
              `\n[scenario-copilot] ${item.id} 批量会话超时，但 spec 已落盘，按已生成保留\n`,
            )
          }
          if (item.hash) {
            caseHashes[item.id] = item.hash
            writeCaseHashes(caseDir, caseHashes)
          }
          updateCasePlan(run, item.id, { state: 'generated', error: '' })
          continue
        }
        updateCasePlan(run, item.id, {
          error: text(record?.error) || text(record?.status) || '批量生成未落盘 spec',
        })
        missingForRetry.push(item)
      }
      // 批内未落盘的个别用例降级回单用例补跑（或无重试次数时标 failed）。
      for (const item of missingForRetry) {
        if (run.cancelRequested) return
        if (maxAttempts > 1) {
          await runOneCase(item, { maxAttemptsOverride: Math.max(1, maxAttempts - 1) })
        } else {
          updateCasePlan(run, item.id, { state: 'failed' })
        }
      }
    }

    try {
      const units =
        batchSize > 1
          ? groupCasesByAc(pendingCases, { maxGroupSize: batchSize }).map((batch) => () =>
              runCaseBatch(batch),
            )
          : pendingCases.map((item) => () => runOneCase(item))
      let cursor = 0
      const workers = Array.from({ length: Math.min(caseConcurrency, units.length) }, async () => {
        while (cursor < units.length && !run.cancelRequested) {
          const currentIndex = cursor
          cursor += 1
          await units[currentIndex]()
        }
      })
      await Promise.all(workers)
      if (run.cancelRequested) {
        finish(run, 'cancelled', null, null)
        return null
      }
      const generated = cases.filter((item) => item.state === 'generated' || item.state === 'reused')
      run.solidify = { state: 'pending', curatedRunId: '', cases: [] }
      let exitCode = 0
      let actuallyExecuted = false
      let playwrightSkipped = false
      let acceptanceTimedOut = false
      let acceptanceTimeoutMs = 0
      if (run.stage === 'generate') {
        exitCode = generated.length === cases.length ? 0 : 1
        if (exitCode === 0) {
          run.paused = true
          run.nextStage = 'execute'
        }
      } else if (!run.noRun && run.stage === 'execute' && generated.length > 0) {
        const specs = generated.map((item) => path.relative(e2eDir, item.specPath))
        const accepted = await runPlaywrightSpecs(run, { specs, cwd: e2eDir })
        if (accepted.skipped) {
          playwrightSkipped = true
          exitCode = 1
        } else {
          actuallyExecuted = Boolean(accepted.parsed)
          exitCode = accepted.ok ? 0 : 1
          if (accepted.timedOut && !accepted.parsed) {
            acceptanceTimedOut = true
            acceptanceTimeoutMs = accepted.acceptTimeoutMs
            run.qualityBlock = {
              code: 'ACCEPTANCE_TIMEOUT',
              message: 'Playwright 验收执行超时，未产出覆盖率证据',
              reasons: [`验收执行超过 ${acceptanceTimeoutMs}ms 被终止`],
            }
          }
          const parsed = accepted.parsed
          if (parsed) {
            run.acceptedParsed = parsed
            run.caseResults = parsed.caseResults
            run.failedTests = parsed.failedTests
            run.stats = parsed.stats
            syncFailedCaseStates(run, parsed)
          }
        }
      } else if (generated.length < cases.length) {
        // 未生成 spec 的用例里，blocked 是合法终态（Generator 已取证并落 fixme）。
        const blockedCount = cases.filter((item) => item.state === 'blocked').length
        exitCode = generated.length + blockedCount === cases.length && blockedCount > 0 ? 0 : 1
      }
      const caseResults =
        Array.isArray(run.caseResults) && run.caseResults.length
          ? run.caseResults
          : (run.casePlan?.cases || [])
              .filter((item) => item.status === 'automatable')
              .map((item) => ({
                title: `${item.id} ${item.title}`,
                status:
                  item.state === 'generated' || item.state === 'reused'
                    ? 'skipped'
                    : item.state === 'generating'
                      ? 'failed'
                      : item.state === 'pending' || item.state === 'blocked'
                        ? 'skipped'
                        : 'failed',
              }))
      run.caseResults = caseResults
      const passedCases = caseResults.filter((item) => item.status === 'passed').length
      const skippedCases = caseResults.filter((item) => item.status === 'skipped').length
      // 未实际跑过 Playwright 时不写状态文件，避免把未执行伪报成「覆盖率 0% 未达阈值」。
      if (actuallyExecuted) {
        const stateFile = writeAgentState(run, {
          totalCases: caseResults.length,
          passedCases,
          skippedCases,
        })
        if (stateFile) run.statePath = stateFile
      } else {
        run.statePath = ''
      }
      run.coverageBasis = actuallyExecuted ? 'executed' : 'static'
      const seedHash = computeAgentSeedHash({
        seedPath,
        fixturesPath: text(run.input?.fixturesPath) || text(config.fixturesPath),
      })
      if (seedHash) {
        run.fixtures = { seedHash, registryHash: '', mutatedReadOnly: [] }
      }
      run.scriptHash = createHash('sha256')
        .update(
          generated
            .map((item) => {
              try {
                return fs.readFileSync(item.specPath, 'utf8')
              } catch {
                return ''
              }
            })
            .join('\n'),
        )
        .digest('hex')
        .slice(0, 16)
      // 落盘后立即做静态校验：把 Generator 反复踩的 4 类缺陷（filter 作用域、
      // 固定唯一字面量、缺清理钩子、整行快照）在验收之前就标出来。
      run.specAudit = auditSpecSources(
        generated.map((item) => {
          let source = ''
          try {
            source = fs.readFileSync(item.specPath, 'utf8')
          } catch {
            source = ''
          }
          return { file: path.basename(item.specPath), source }
        }),
      )
      if (run.specAudit.length) {
        appendLog(run, `\n[scenario-copilot] ${summarizeSpecAudit(run.specAudit)}\n`)
      }
      // blocked（product-bug / precondition-unmet）是合法终态：Generator 已给出取证结论并落盘
      // test.fixme spec，不算失败。只要求「所有 automatable 用例都落地成 generated/reused/blocked」，
      // 且实际执行的结果里没有 failed（skipped 只来自 blocked 的 fixme 用例）。
      const blockedCases = cases.filter((item) => item.state === 'blocked')
      const resolvedCases = generated.length + blockedCases.length === cases.length
      const failedResults = caseResults.filter((item) => item.status === 'failed')
      const allPassed =
        actuallyExecuted &&
        resolvedCases &&
        caseResults.length > 0 &&
        failedResults.length === 0
      const acceptanceId = run.acceptedParsed
        ? recordCuratedAcceptance(run, {
            specs: generated.map((item) => path.relative(e2eDir, item.specPath)),
            parsed: run.acceptedParsed,
            ok: exitCode === 0 && allPassed,
          })
        : ''
      run.curatedRunId = acceptanceId
      const unverifiedOk = (run.noRun || run.stage === 'generate') && exitCode === 0
      const solidifyState = unverifiedOk
        ? 'pending'
        : allPassed && exitCode === 0
          ? blockedCases.length
            ? 'blocked'
            : 'solidified'
          : 'failed'
      run.solidify = {
        state: solidifyState,
        blockedCases: blockedCases.map((item) => item.id),
        curatedRunId: acceptanceId,
        cases: (run.casePlan?.cases || [])
          .filter((item) => item.status === 'automatable')
          .map((item) => ({
            id: item.id,
            state:
              item.state === 'generated' || item.state === 'reused'
                ? allPassed
                  ? 'solidified'
                  : item.state
                : item.state,
            specPath: item.specPath,
          })),
      }
      const error =
        exitCode === 0
          ? null
          : playwrightSkipped
            ? '未找到 Playwright，无法完成验收执行'
            : acceptanceTimedOut
              ? `Playwright 验收执行超过 ${acceptanceTimeoutMs}ms 被终止，未产出覆盖率证据`
              : `agent-mcp 固化未完成：${generated.length}/${cases.length} 个 CASE 生成成功${
                blockedCases.length ? `，${blockedCases.length} 个阻塞` : ''
              }，${caseResults.filter((item) => item.status === 'failed').length} 个用例未通过验收`
      finish(run, exitCode === 0 ? 'succeeded' : 'failed', exitCode, error)
      return null
    } catch (error) {
      const message = String(error?.message || error)
      appendLog(run, `\n[scenario-copilot] agent-mcp 运行失败: ${message}\n`)
      finish(run, run.cancelRequested ? 'cancelled' : 'failed', null, message)
      return null
    }
  }

  /**
   * curated 重跑验收：把固化后的 spec 执行结果记成一条 kind='curated' 的运行记录，
   * 让 gate.js 拿到 curated 证据（artifact.curatedRunId 指向它）。返回该运行 id。
   */
  function recordCuratedAcceptance(run, { specs, parsed, ok }) {
    if (!parsed) return ''
    const id = `sc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const acceptance = {
      id,
      kind: 'curated',
      engine: 'agent-mcp',
      groupId: run.groupId || '',
      regressionName: 'agent-mcp 固化验收',
      status: 'running',
      subject: { kind: 'curated', key: run.stateKey, title: run.taskTitle },
      // curated 证据按 subjectKey 归属：这里复用生成运行的 stateKey，让门禁记录能同时看到
      // generated 与 curated 两侧证据。
      subjectKey: run.stateKey,
      requirementId: run.requirementId || '',
      requirementCode: run.requirementCode || '',
      taskKey: run.taskKey || '',
      taskTitle: run.taskTitle,
      outline: run.outline,
      witopsTaskNo: run.witopsTaskNo,
      trellisTaskNo: run.trellisTaskNo,
      testVersion: run.testVersion,
      stateKey: run.stateKey,
      stage: 'execute',
      paused: false,
      nextStage: '',
      resumed: false,
      failedTests: parsed.failedTests || [],
      caseResults: parsed.caseResults || [],
      stats: parsed.stats || null,
      fixtures: null,
      statePath: '',
      input: {
        outline: run.outline,
        targetUrl: run.targetUrl,
        mode: 'curated',
        parentRunId: run.id,
        specs,
      },
      targetUrl: run.targetUrl,
      noRun: false,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
      exitCode: ok ? 0 : 1,
      scriptPath: run.plan?.e2eDir || '',
      error: null,
      logs: `[scenario-copilot] agent-mcp 固化验收：${specs.join(', ')}\n`,
      stdout: '',
      attempt: 1,
    }
    runs.set(id, acceptance)
    prune()
    finish(acceptance, ok ? 'succeeded' : 'failed', ok ? 0 : 1, null)
    return id
  }

  /**
   * runs.heal：对失败用例启动 Healer，返回 { outcome, patchSummary, fixmeReason }。
   * spec-fixed 自动重跑验收；product-bug 留下缺陷证据，供上层一键建 Trellis 任务。
   */
  async function healRun(input = {}) {
    const run = text(input.id) ? runs.get(text(input.id)) : null
    if (text(input.id) && !run) throw ctx.error(2004, '运行记录不存在')
    if (run?.kind === 'curated') {
      throw ctx.error(2014, 'curated 回归不支持 Healer，请直接修复既有 spec')
    }
    const caseId = text(input.caseId)
    const planCase = (run?.casePlan?.cases || []).find((item) => item.id === caseId)
    const failed = (run?.caseResults || []).filter((item) => item.status === 'failed')
    const fallback =
      planCase || (run?.casePlan?.cases || []).find((item) => item.status === 'automatable')
    const specPath = text(input.specPath) || text(fallback?.specPath)
    if (!specPath) throw ctx.error(2014, 'Healer 需要失败的 spec 路径或带 CASE 计划的运行')
    const repoRoot = text(run?.plan?.repoRoot) || workspaceDir()
    if (!withinDir(repoRoot, specPath)) {
      throw ctx.error(2018, `Healer 只允许修复工作目录内的 spec：${specPath}`)
    }
    const relativeSpec = relativeGlob(repoRoot, path.resolve(specPath))
    const engine = agentEngine()
    const targetUrl = text(input.targetUrl) || text(run?.targetUrl) || text(config.targetUrl)
    const seedPath = text(run?.plan?.seedPath) || agentSeedPath()
    const errorMessage =
      text(input.errorMessage) ||
      text((run?.failures || []).find((item) => item.stepId === caseId)?.errorMessage) ||
      text(failed.find((item) => caseId && item.title.includes(caseId))?.title) ||
      text(failed[0]?.title)
    if (run) {
      appendLog(run, `\n[scenario-copilot] 启动 Healer：${caseId || path.basename(specPath)}\n`)
      persist()
    }
    const { record } = await engine.runSession({
      label: `heal:${run?.id || 'standalone'}:${caseId || path.basename(specPath)}`,
      prompt: buildHealerPrompt({
        caseId: caseId || fallback?.id || '',
        caseTitle: fallback?.title || '',
        specPath,
        runReportPath: text(input.runReportPath) || text(run?.runReportPath),
        tracePath: text(input.tracePath),
        errorMessage,
        targetUrl,
        seedPath,
      }),
      cwd: repoRoot,
      allowedWriteGlobs: relativeSpec ? [relativeSpec] : [],
      env: buildAgentEnv(targetUrl),
      configPath: text(config.playwrightConfigPath) || playwrightConfigOf(agentE2eDir()),
      timeoutMs: Number(config.agentRunTimeoutMs) || undefined,
    })
    const parsed = parseHealOutcome(record?.summary || '')
    const outcome = record?.status === 'succeeded' ? parsed.outcome : 'blocked'
    const patches = parsed.patchSummary
      ? [{ path: relativeSpec || specPath, reason: parsed.patchSummary }]
      : []
    let curatedRunId = ''
    if (run) {
      const accepted = outcome === 'spec-fixed'
      run.heal = {
        applied: outcome === 'spec-fixed' ? 1 : 0,
        skipped: outcome === 'blocked' ? 1 : 0,
        rejected: outcome === 'product-bug' ? 1 : 0,
        patches,
        outcome,
        patchSummary: parsed.patchSummary,
        fixmeReason: parsed.fixmeReason,
      }
      if (accepted) {
        const e2eDir = text(run.plan?.e2eDir) || agentE2eDir()
        const runnableCases = (run.casePlan?.cases || []).filter(
          (item) =>
            item.status === 'automatable' && item.specPath && fs.existsSync(item.specPath),
        )
        const specs = runnableCases.map((item) => path.relative(e2eDir, item.specPath))
        const result = specs.length
          ? await runPlaywrightSpecs(run, { specs, cwd: e2eDir })
          : { ok: false, skipped: true, parsed: null }
        if (result.parsed) {
          run.acceptedParsed = result.parsed
          run.caseResults = result.parsed.caseResults
          run.failedTests = result.parsed.failedTests
          run.stats = result.parsed.stats
          run.coverageBasis = 'executed'
          run.exitCode = result.ok ? 0 : 1
          if (result.ok) run.error = null
          for (const entry of runnableCases) {
            if (entry.state === 'failed') entry.state = 'generated'
          }
          syncFailedCaseStates(run, result.parsed)
          const passedCases = result.parsed.caseResults.filter(
            (item) => item.status === 'passed',
          ).length
          const skippedCases = result.parsed.caseResults.filter(
            (item) => item.status === 'skipped',
          ).length
          const stateFile = writeAgentState(run, {
            totalCases: result.parsed.caseResults.length,
            passedCases,
            skippedCases,
          })
          if (stateFile) run.statePath = stateFile
          run.scriptHash = createHash('sha256')
            .update(
              runnableCases
                .map((item) => {
                  try {
                    return fs.readFileSync(item.specPath, 'utf8')
                  } catch {
                    return ''
                  }
                })
                .join('\n'),
            )
            .digest('hex')
            .slice(0, 16)
          curatedRunId = recordCuratedAcceptance(run, {
            specs,
            parsed: result.parsed,
            ok: result.ok,
          })
          const allPassed =
            result.ok &&
            result.parsed.caseResults.length > 0 &&
            passedCases === result.parsed.caseResults.length
          run.solidify = {
            state: allPassed ? 'solidified' : 'failed',
            curatedRunId: curatedRunId || run.curatedRunId || '',
            cases: (run.casePlan?.cases || [])
              .filter((item) => item.status === 'automatable')
              .map((item) => ({
                id: item.id,
                state:
                  (item.state === 'generated' || item.state === 'reused') && allPassed
                    ? 'solidified'
                    : item.state,
                specPath: item.specPath,
              })),
          }
          recomputeRunQuality?.(run)
        }
        run.curatedRunId = curatedRunId || run.curatedRunId
        run.finishNote = result.ok ? 'healed' : 'heal-failed'
      }
      if (outcome === 'product-bug' && parsed.fixmeReason) {
        const list = Array.isArray(run.failures) ? run.failures : []
        run.failures = [
          ...list.filter((item) => item.stepId !== caseId),
          {
            testTitle: `${caseId || ''} ${fallback?.title || ''}`.trim() || path.basename(specPath),
            category: 'PRODUCT_BUG',
            owner: 'product',
            reason: parsed.fixmeReason,
            stepId: caseId,
            errorMessage,
            hasTrace: Boolean(text(input.tracePath)),
            hasErrorContext: false,
            lastPass: '',
          },
        ]
      }
      run.gate = gateSnapshotFor(run)
      persist()
      // Healer 会改写失败分类（PRODUCT_BUG）与验收结果：必须重新评估门禁证据，
      // 否则 draft 记录还停在 heal 之前的结论。
      await gateBook
        .evaluateRun(withRunReport(run), {
          actor: 'system',
          requestId: `evaluate:${run.id}:heal:${Date.now()}`,
          reason: `heal:${outcome}`,
        })
        .catch(() => null)
      run.gate = gateSnapshotFor(run)
      persist()
    }
    return {
      runId: run?.id || '',
      caseId: caseId || fallback?.id || '',
      specPath,
      // 不能叫 status：宿主把带 status 字段的返回值当成 {status, body} HTTP 信封。
      sessionStatus: record?.status || 'failed',
      outcome,
      patchSummary: parsed.patchSummary,
      fixmeReason: parsed.fixmeReason,
      curatedRunId,
    }
  }

  /**
   * agent-mcp 引擎的 Planner 通道：把 PRD / 测试要点 + targetUrl + seed.spec.ts 交给
   * Playwright Test Planner（注入 playwright-test MCP），产出带
   * automatable / manual / unsupported 标注的大纲，回填 outlines.manifest.json。
   */
  async function generateAgentOutline(input = {}) {
    const directory = outlineDirOf(config)
    if (!directory) throw ctx.error(2002, '未配置 outlinesDir（测试大纲目录）')
    fs.mkdirSync(directory, { recursive: true })
    const targetUrl = text(input.targetUrl) || text(config.targetUrl)
    if (!/^https?:\/\//i.test(targetUrl)) {
      throw ctx.error(2003, 'agent-mcp 生成大纲需要配置测试地址（targetUrl）')
    }
    const preview = input.preview === true
    const title = text(input.title) || 'Agent 生成大纲'
    const desiredName = `${slugify(outlineStem(text(input.name) || title))}.md`
    const targetOutlineFile = path.join(directory, desiredName)
    if (!preview && input.overwrite === false && fs.existsSync(targetOutlineFile)) {
      throw ctx.error(2009, `大纲已存在: ${desiredName}`)
    }
    const draftName = `.planner-draft-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.md`
    const outlineFile = preview ? path.join(directory, draftName) : targetOutlineFile
    const repoRoot = workspaceDir()
    const e2eDir = agentE2eDir()
    const seedPath = agentSeedPath()
    const relDirectory = relativeGlob(repoRoot, directory)
    const prdText = [text(input.requirementText), text(input.notes)].filter(Boolean).join('\n\n')
    const engine = agentEngine()
    const started = Date.now()
    let record = null
    let content = ''
    let writtenName = desiredName
    try {
      try {
        const session = await engine.runSession({
          label: `planner:${preview ? draftName : desiredName}`,
          prompt: buildPlannerPrompt({
            prdText,
            targetUrl,
            seedPath,
            outlineName: outlineFile,
            e2eDir: relativeGlob(repoRoot, e2eDir) || e2eDir,
            route: text(input.targetRoute),
          }),
          cwd: repoRoot,
          allowedWriteGlobs: relDirectory ? [`${relDirectory}/*.md`, `${relDirectory}/**/*.md`] : [],
          timeoutMs: Number(config.outlineTimeoutMs) || undefined,
          env: buildAgentEnv(targetUrl),
          configPath: text(config.playwrightConfigPath) || playwrightConfigOf(e2eDir),
        })
        record = session.record
      } catch (error) {
        throw ctx.error(2006, `大纲生成失败: ${String(error?.message || error)}`)
      }
      if (record?.status !== 'succeeded') {
        throw ctx.error(
          2006,
          `大纲生成失败: Planner 会话结束状态 ${record?.status || 'unknown'}${
            record?.error ? `（${record.error}）` : ''
          }`,
        )
      }
      // Planner 可能把计划写到同目录的另一个文件名：优先取指定路径，否则取对话期间最新的 .md。
      if (fs.existsSync(outlineFile)) {
        content = fs.readFileSync(outlineFile, 'utf8')
      } else {
        const candidates = fs
          .readdirSync(directory, { withFileTypes: true })
          .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name))
          .map((entry) => path.join(directory, entry.name))
          .filter((file) => fs.statSync(file).mtimeMs >= started - 1000)
          .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
        if (candidates.length) {
          writtenName = path.basename(candidates[0])
          content = fs.readFileSync(candidates[0], 'utf8')
          if (preview) fs.rmSync(candidates[0], { force: true })
        }
      }
    } finally {
      if (preview && fs.existsSync(outlineFile)) {
        fs.rmSync(outlineFile, { force: true })
      }
    }
    if (!content.trim()) {
      throw ctx.error(2006, '大纲生成失败: Planner 未产出大纲文件（计划文件未落盘）')
    }
    const { cases, plan } = planOfOutline(content)
    if (cases.length === 0) {
      throw ctx.error(2006, '大纲生成失败: Planner 产出的大纲缺少 `### CASE-NNN` 用例')
    }
    const prdCoverage = checkPrdCoverage(prdText, content)
    const coverageWarning =
      prdCoverage.required.length >= 2 && prdCoverage.missing.length > 0
        ? [`PRD 验收点未覆盖：${prdCoverage.missing.join('、')}`]
        : []
    const steps = content.split('\n').filter((line) => /^\s*[-*\d]/.test(line)).length
    if (preview) {
      const heading = /^#\s+(.+)$/m.exec(content)
      return {
        title: heading ? heading[1].trim() : title,
        content,
        cases: cases.length,
        steps,
        warnings: coverageWarning,
        outlineIssues: [],
        outlineBlocked: false,
        annotations: plan,
        prdCoverage,
        source: 'agent-planner',
      }
    }
    const rawReqId = text(input.requirementId)
    const requirementIds = /^\d+$/.test(rawReqId) ? [rawReqId] : undefined
    const requirementCodes = [
      ...(rawReqId && !/^\d+$/.test(rawReqId) ? [rawReqId] : []),
      ...(text(input.requirementCode) ? [text(input.requirementCode)] : []),
    ]
    const taskKeys = text(input.taskKey) ? [text(input.taskKey)] : undefined
    const saved = saveOutline({
      content,
      name: writtenName,
      title,
      overwrite: input.overwrite === false ? false : true,
      scope: taskKeys?.length ? 'task' : 'requirement',
      requirementIds,
      requirementCodes: requirementCodes.length ? [...new Set(requirementCodes)] : undefined,
      taskKeys,
      route: text(input.targetRoute),
      source: 'agent-planner',
      prdCoverage,
    })
    return {
      title: saved.title,
      content,
      cases: cases.length,
      steps,
      warnings: [...(saved.warnings || []), ...coverageWarning],
      outlineIssues: saved.outlineIssues || [],
      outlineBlocked: saved.outlineBlocked || false,
      annotations: plan,
      prdCoverage,
      outline: saved.outline,
      source: 'agent-planner',
    }
  }

  const healJobs = new Map()
  const HEAL_JOB_TTL_MS = 30 * 60 * 1000
  const HEAL_JOB_LIMIT = 20

  function pruneHealJobs(now = Date.now()) {
    for (const [id, job] of healJobs) {
      if (job.state === 'running') continue
      if (now - Date.parse(job.finishedAt || job.startedAt) > HEAL_JOB_TTL_MS) {
        healJobs.delete(id)
      }
    }
    if (healJobs.size <= HEAL_JOB_LIMIT) return
    for (const [id, job] of healJobs) {
      if (healJobs.size <= HEAL_JOB_LIMIT) break
      if (job.state !== 'running') healJobs.delete(id)
    }
  }

  /** 异步启动 Healer 任务，避免面板经过宿主 http/request 30s 超时限制。 */
  function startHealJob(input = {}) {
    pruneHealJobs()
    const id = `hl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const job = {
      id,
      state: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: '',
      result: null,
      error: '',
      code: null,
      status: null,
    }
    healJobs.set(id, job)
    Promise.resolve()
      .then(() => healRun(input))
      .then((result) => {
        job.state = 'done'
        job.result = result
        job.finishedAt = new Date().toISOString()
      })
      .catch((error) => {
        job.state = 'failed'
        job.error = error?.message || String(error)
        job.code = error?.code ?? null
        job.status = Number.isInteger(error?.status) ? error.status : 400
        job.finishedAt = new Date().toISOString()
      })
    return { id: job.id, state: job.state, startedAt: job.startedAt }
  }

  function healJobResult(id) {
    const job = healJobs.get(text(id))
    if (!job) throw ctx.error(2004, 'Healer 任务不存在或已过期')
    return {
      id: job.id,
      state: job.state,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt || '',
      result: job.result || null,
      error: job.error || '',
      code: job.code,
    }
  }

  /** 只取消指定 run 当前正在运行的 ACP 会话，避免误杀并发中的其他任务。 */
  async function cancelAgentRun(run) {
    if (!agentEngineInstance) return
    const ids = new Set(Array.isArray(run?.activeAcpRunIds) ? run.activeAcpRunIds : [])
    const activeId = text(run?.activeAcpRunId)
    if (activeId) ids.add(activeId)
    for (const id of ids) {
      await agentEngineInstance.cancel(id)
    }
  }

  async function dispose() {
    if (!agentEngineInstance) return
    await agentEngineInstance.cancel()
  }

  return {
    startAgentRun,
    healRun,
    startHealJob,
    healJobResult,
    generateAgentOutline,
    cancelAgentRun,
    dispose,
  }
}
