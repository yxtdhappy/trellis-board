/** curated 回归入口：已配置的大纲与 spec 的预检与执行（不生成 spec）。 */
function setCuratedHint(message, tone = 'warn') {
  const hint = $('curated-hint')
  hint.textContent = message || ''
  hint.style.color = tone === 'muted' ? 'var(--tb-muted-fg)' : ''
}

function curatedRow(ok, name, detail) {
  return el('li', { className: `check-item ${ok ? 'check-ok' : 'check-missing'}` }, [
    el('span', { className: 'check-mark', textContent: ok ? '✓' : '✗' }),
    el('span', { className: 'check-name', textContent: name }),
    el('span', { className: 'check-detail tb-muted tb-small', textContent: detail || '' }),
  ])
}

function renderCurated(result) {
  state.curated = result
  const outlines = $('curated-outlines')
  outlines.replaceChildren()
  for (const outline of result.outlines || []) {
    const ok = outline.present && outline.hasCoverageMap && outline.caseCount > 0
    outlines.append(
      curatedRow(
        ok,
        outline.name,
        ok ? `${outline.caseCount} 个用例` : outline.problems.join(' / ') || '不可用',
      ),
    )
  }
  const specs = $('curated-specs')
  specs.replaceChildren()
  for (const spec of result.specs || []) {
    const ok = spec.present && spec.size > 0
    specs.append(curatedRow(ok, spec.name, ok ? `${spec.size}B` : 'spec 缺失'))
  }
  const bin = result.playwright?.bin
  $('curated-playwright').textContent = bin
    ? `Playwright：${bin}${result.playwright.source === 'config' ? '（配置）' : '（自动探测）'}`
    : 'Playwright：未找到，无法执行 curated 回归'
  $('curated-warning').textContent = result.specEnvWarning || ''
  $('curated-warning').style.color = result.specEnvWarning ? '#874d00' : ''
  $('curated-start').disabled = !result.ready
  setCuratedHint(
    result.ready
      ? '预检通过，可直接运行 curated 回归'
      : `预检未通过：${(result.problems || []).length} 个问题`,
    result.ready ? 'muted' : 'warn',
  )
}

async function loadCurated() {
  try {
    const result = await bridge.get('/curated')
    renderCurated(result)
    return result
  } catch (error) {
    setCuratedHint(error.message)
    return null
  }
}

async function startCurated() {
  const button = $('curated-start')
  button.disabled = true
  setCuratedHint('正在启动 curated 回归…', 'muted')
  try {
    const result = await bridge.post('/regressions/curated', {
      targetUrl: $('target').value,
      username: $('username').value,
      password: $('password').value,
      orgName: $('org').value,
      noRun: $('curated-no-run').checked,
    })
    state.selected = result.run.id
    await loadRuns()
    await loadRun(result.run.id)
    startPolling()
    setCuratedHint(
      result.run.noRun
        ? '已记录预检结果（noRun，未执行浏览器用例）'
        : `已下发 curated 回归：${statusText(result.run.status)}`,
      'muted',
    )
  } catch (error) {
    setCuratedHint(error.message)
  } finally {
    button.disabled = !(state.curated?.ready ?? false)
  }
}

/** 入口页签：Regression（curated，默认） / Generate（实验态）。 */
function setEntryTab(tab) {
  const next = tab === 'generate' ? 'generate' : 'regression'
  state.entry = next
  $('entry-regression').hidden = next !== 'regression'
  $('entry-generate').hidden = next !== 'generate'
  for (const [id, value] of [
    ['tab-regression', 'regression'],
    ['tab-generate', 'generate'],
  ]) {
    const button = $(id)
    button.setAttribute('aria-selected', String(next === value))
    button.classList.toggle('active', next === value)
  }
  if (next === 'generate') void refreshQueueHint()
  else $('queue-hint').textContent = ''
}

$('tab-regression').addEventListener('click', () => {
  setEntryTab('regression')
  void loadCurated()
})
$('tab-generate').addEventListener('click', () => setEntryTab('generate'))
$('curated-start').addEventListener('click', () => void startCurated())
