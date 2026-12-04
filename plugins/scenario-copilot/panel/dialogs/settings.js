const SETTINGS_INPUTS = {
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
}

function setSettingsHint(message, tone = 'warn') {
  const hint = $('settings-hint')
  hint.textContent = message || ''
  hint.style.color = tone === 'muted' ? 'var(--tb-muted-fg)' : ''
}

function renderSettingsEffective(result) {
  const effective = result?.effective || {}
  const secret = result?.hasSecret || {}
  const parts = [
    `CLI：${effective.cliEntry ? '已找到' : '未找到'}`,
    `大纲目录：${effective.outlinesDir || '未配置'}`,
    `可生成大纲：${effective.canGenerateWithLlm ? '是' : '否'}`,
    `LLM Key：${secret.llmApiKey ? '已保存' : '未保存'}`,
    `密码：${secret.password ? '已保存' : '未保存'}`,
  ]
  $('settings-effective').textContent = parts.join(' · ')
}

async function openSettingsDialog() {
  setSettingsHint('')
  $('settings-effective').textContent = ''
  for (const id of Object.values(SETTINGS_INPUTS)) $(id).value = ''
  $('cfg-password').value = ''
  $('cfg-llm-key').value = ''
  $('settings-dialog').showModal()
  try {
    const result = await bridge.get('/settings')
    const values = result?.values || {}
    for (const [field, id] of Object.entries(SETTINGS_INPUTS)) {
      $(id).value = values[field] ?? ''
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
    body[field] = $(id).value.trim()
  }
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
