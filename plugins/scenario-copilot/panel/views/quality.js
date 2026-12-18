/** 运行质量区块：覆盖率、占位步骤、空壳用例、选择器告警与门槛结论。 */
function qualityRow(label, value, tone = '') {
  return el('div', { className: `quality-row${tone ? ` quality-${tone}` : ''}` }, [
    el('span', { textContent: `${label}：` }),
    el('code', { textContent: String(value) }),
  ])
}

function coverageText(coverage) {
  if (!coverage || !coverage.available) return '不可用（未生成脚本 / 无结果行）'
  const summary = []
  if (Number.isFinite(coverage.ratio)) summary.push(`${(coverage.ratio * 100).toFixed(1)}%`)
  if (coverage.passed === true) summary.push('通过')
  else if (coverage.passed === false) summary.push('未通过')
  else summary.push('阈值未知')
  const detail = []
  if (Number.isFinite(coverage.matched)) detail.push(`matched ${coverage.matched}`)
  if (Number.isFinite(coverage.partial)) detail.push(`partial ${coverage.partial}`)
  if (Number.isFinite(coverage.missing)) detail.push(`missing ${coverage.missing}`)
  const head = summary.join(' · ')
  return detail.length ? `${head}（${detail.join(' / ')}）` : head
}

function gateText(quality) {
  const blocking = (quality.reasons || []).filter((reason) => reason.severity !== 'warn')
  const warnings = (quality.reasons || []).filter((reason) => reason.severity === 'warn')
  const describe = (reasons) => reasons.map((reason) => reason.message).join('；')
  if (quality.gate === 'passed') {
    return {
      text: warnings.length ? `达到门槛；提示：${describe(warnings)}` : '达到门槛',
      tone: '',
    }
  }
  if (quality.gate === 'unknown') {
    return { text: `未知：${describe(blocking) || '未检测到覆盖率结论'}`, tone: 'warn' }
  }
  // 结构化阻断（坏脚本语法门）：不是"未达门槛的实验态"，而是脚本未通过阻断。
  if (quality.gate === 'failed') {
    return { text: `阻断：${describe(blocking) || '质量门阻断'}`, tone: 'warn' }
  }
  return { text: `未达门槛：${describe(blocking)}`, tone: 'warn' }
}

function selectorWarningsDetails(warnings) {
  const details = el('details', { className: 'quality-details' })
  details.append(el('summary', { textContent: `选择器契约告警（${warnings.length}）` }))
  for (const warning of warnings) {
    details.append(
      el('div', {
        className: 'quality-warn',
        textContent: `line ${warning.line} [${warning.rule}] ${warning.message}`,
      }),
    )
  }
  return details
}

function renderQuality(run) {
  const quality = run.quality || null
  const coverage = run.coverage || null
  if (!quality && !coverage) return null
  const experimental = run.status === 'experimental' || quality?.experimental === true
  const block = el('div', { className: 'quality-block' })
  const head = el('div', { className: 'quality-head' }, [
    el('span', { className: 'quality-title', textContent: '质量门槛' }),
  ])
  if (experimental) {
    head.append(el('span', { className: 'tb-chip tb-chip-experimental', textContent: '实验态' }))
  }
  block.append(head)
  block.append(qualityRow('覆盖率', coverageText(coverage)))
  if (quality) {
    block.append(
      qualityRow('占位步骤', `${quality.placeholderSteps} 个（断言 ${quality.assertionCount} 条）`),
    )
    block.append(
      qualityRow(
        '空壳用例',
        quality.hollowCases.length ? `${quality.hollowCases.length} 个` : '无',
      ),
    )
    block.append(
      qualityRow(
        '选择器告警',
        quality.selectorWarnings.length ? `${quality.selectorWarnings.length} 条` : '无',
      ),
    )
    const conclusion = gateText(quality)
    block.append(qualityRow('门槛结论', conclusion.text, conclusion.tone))
    if (quality.selectorWarnings.length) {
      block.append(selectorWarningsDetails(quality.selectorWarnings))
    }
    if (experimental) {
      block.append(
        el('div', {
          className: 'quality-note',
          textContent: '实验态：生成脚本不作为验收依据，验收请用 curated 回归。',
        }),
      )
    }
  }
  return block
}
