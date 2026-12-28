const SETTINGS_INPUTS = {
  engine: 'cfg-engine',
  agentLabel: 'cfg-agent-label',
  agentE2eDir: 'cfg-agent-e2e-dir',
  agentSeedSpec: 'cfg-agent-seed-spec',
  agentPollIntervalMs: 'cfg-agent-poll-interval',
  agentRunTimeoutMs: 'cfg-agent-run-timeout',
  agentMaxGenerateAttempts: 'cfg-agent-max-attempts',
  agentCaseConcurrency: 'cfg-agent-case-concurrency',
  agentBatchSize: 'cfg-agent-batch-size',
  playwrightConfigPath: 'cfg-playwright-config',
  scenarioRoot: 'cfg-scenario-root',
  workspaceDir: 'cfg-workspace',
  outlinesDir: 'cfg-outlines-dir',
  targetUrl: 'cfg-target',
  defaultOutline: 'cfg-default-outline',
  orgName: 'cfg-org',
  username: 'cfg-username',
  storageState: 'cfg-storage-state',
  llmBaseUrl: 'cfg-llm-base',
  llmModel: 'cfg-llm-model',
  genChunkCases: 'cfg-gen-chunk-cases',
  curatedSpecDir: 'cfg-curated-spec-dir',
  playwrightBin: 'cfg-playwright-bin',
  maxConcurrentGenerations: 'cfg-max-concurrent',
  generationRetryAttempts: 'cfg-generation-retry-attempts',
  generationRetryBaseMs: 'cfg-generation-retry-base',
  llmRetries: 'cfg-llm-retries',
  canonicalPack: 'cfg-canonical-pack',
  fixturesPath: 'cfg-fixtures-path',
  curatedOutlines: 'cfg-curated-outlines',
  curatedSpecs: 'cfg-curated-specs',
  gateGeneratedRatio: 'cfg-gate-generated-ratio',
  gateGeneratedDelta: 'cfg-gate-generated-delta',
  curatedGateMinCases: 'cfg-curated-gate-min-cases',
  gateEvidenceTtlHours: 'cfg-gate-evidence-ttl',
  quarantineGreenRuns: 'cfg-quarantine-green-runs',
}

/** 布尔型配置单独处理：input.value 对 checkbox 恒为 'on'，不能当字符串存。 */
const SETTINGS_CHECKBOX = {
  gateRequireSeedHash: 'cfg-gate-require-seed',
  allowFixtureScripts: 'cfg-allow-fixture-scripts',
  specAuditRegenerate: 'cfg-spec-audit-regenerate',
}

/** 清单类配置以逗号/换行输入，保存前拆成数组交给服务端 normalizeConfig。 */
const SETTINGS_LIST_FIELDS = new Set(['curatedOutlines', 'curatedSpecs'])

function settingsInputText(value) {
  return Array.isArray(value) ? value.join(', ') : value ?? ''
}

function gatePercent(value) {
  return Number.isFinite(Number(value)) ? `${(Number(value) * 100).toFixed(1)}%` : '70.0%'
}

function gateDelta(value) {
  return Number.isFinite(Number(value)) ? `+${(Number(value) * 100).toFixed(1)}pp` : '+30.0pp'
}
function setSettingsHint(message, tone = 'warn') {
  const hint = $('settings-hint')
  hint.textContent = message || ''
  hint.style.color = tone === 'muted' ? 'var(--tb-muted-fg)' : ''
}

function renderSettingsEffective(result) {
  const effective = result?.effective || {}
  const secret = result?.hasSecret || {}
  // 面板展示的是「本次生成实际会用的开关」：空值等于 canonical 关闭，不要显示成空串。
  const canonicalPack = result?.values?.canonicalPack || ''
  const effectiveEngine =
    effective.engine || effective.outlineEngine || result?.values?.engine || 'agent-mcp'
  const configuredEngine = result?.values?.engine || 'agent-mcp'
  const isFallbackToAgent =
    effectiveEngine === 'agent-mcp' && configuredEngine === 'legacy-cli'
  const isFallbackToLegacy =
    effectiveEngine === 'legacy-cli' && configuredEngine !== 'legacy-cli'
  const engineLabel =
    effectiveEngine === 'agent-mcp'
      ? isFallbackToAgent
        ? 'agent-mcp（CLI 缺失，已自动回退）'
        : 'agent-mcp（Playwright Test Agents）'
      : isFallbackToLegacy
        ? 'legacy-cli（ACP 未就绪，已自动回退）'
        : 'legacy-cli（mom-cli 盲生成，冻结）'
  const parts = [
    `引擎：${engineLabel}`,
    `CLI：${effective.cliEntry ? '已找到' : '未找到'}`,
    `大纲目录：${effective.outlinesDir || '未配置'}`,
    `可生成大纲：${effective.canGenerateOutline ? '是' : '否'}`,
    `curated：${effective.curatedSpecDir || '未配置'}`,
    `Playwright：${effective.playwrightBin ? '已找到' : '未找到'}`,
    `生成并发：${effective.maxConcurrentGenerations ?? 1}`,
    `agent-mcp 并发/批次：${effective.agentCaseConcurrency ?? 1} × ${effective.agentBatchSize ?? 1}（静态校验打回：${effective.specAuditRegenerate ? '开' : '关'}）`,
    `门禁：覆盖率 ≥ ${gatePercent(effective.gate?.generatedRatio)} 或 ${gateDelta(effective.gate?.generatedDelta)} · curated ≥ ${effective.gate?.curatedGateMinCases ?? 10} 例 · 证据 ${effective.gate?.evidenceTtlHours ?? 72}h`,
    `Canonical Pack：${canonicalPack || '关闭'}`,
    `LLM Key：${secret.llmApiKey ? '已保存' : '未保存'}`,
    `密码：${secret.password ? '已保存' : '未保存'}`,
  ]
  $('settings-effective').textContent = parts.join(' · ')
}

async function openSettingsDialog() {
  setSettingsHint('')
  $('settings-effective').textContent = ''
  for (const id of Object.values(SETTINGS_INPUTS)) $(id).value = ''
  for (const id of Object.values(SETTINGS_CHECKBOX)) $(id).checked = true
  $('cfg-password').value = ''
  $('cfg-llm-key').value = ''
  $('settings-dialog').showModal()
  try {
    const result = await bridge.get('/settings')
    const values = result?.values || {}
    for (const [field, id] of Object.entries(SETTINGS_INPUTS)) {
      $(id).value = settingsInputText(values[field])
    }
    for (const [field, id] of Object.entries(SETTINGS_CHECKBOX)) {
      $(id).checked = values[field] !== false
    }
    renderSettingsEffective(result)
  } catch (error) {
    setSettingsHint(error.message)
  }
}

async function saveSettings() {
  const button = $('settings-save')
  button.disabled = true
  setSettingsHint('正在保存…', 'muted')
  const body = {}
  for (const [field, id] of Object.entries(SETTINGS_INPUTS)) {
    const value = $(id).value.trim()
    body[field] = SETTINGS_LIST_FIELDS.has(field) ? value.split(/[\s,，;；]+/).filter(Boolean) : value
  }
  for (const [field, id] of Object.entries(SETTINGS_CHECKBOX)) body[field] = $(id).checked
  const password = $('cfg-password').value
  const llmApiKey = $('cfg-llm-key').value
  if (password) body.password = password
  if (llmApiKey) body.llmApiKey = llmApiKey
  try {
    const result = await bridge.post('/settings', body)
    renderSettingsEffective(result)
    setSettingsHint('配置已保存', 'muted')
    $('cfg-password').value = ''
    $('cfg-llm-key').value = ''
    await boot()
  } catch (error) {
    setSettingsHint(error.message)
  } finally {
    button.disabled = false
  }
}

$('open-settings').addEventListener('click', () => void openSettingsDialog())
$('settings-close').addEventListener('click', () => $('settings-dialog').close())
$('settings-save').addEventListener('click', () => void saveSettings())
