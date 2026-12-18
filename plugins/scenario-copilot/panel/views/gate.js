/**
 * 质量门禁区块：draft → reviewed → stable 三态、阻塞原因与 review/promote/rollback 操作。
 *
 * 门禁生命周期由插件持有（core 只给证据）。面板没有角色模型：`actor` 只是留痕，
 * 不是权限控制，所以这里要求显式填写操作人，默认记住上一次的输入。
 */
const GATE_STATE_LABEL = { draft: '草案', reviewed: '已审核', stable: '已稳定' }
const GATE_STATE_CHIP = {
  draft: 'tb-chip',
  reviewed: 'tb-chip tb-chip-warn',
  stable: 'tb-chip tb-chip-ok',
}
const GATE_ACTOR_KEY = 'scenario-copilot.gate-actor'

function gateActor() {
  return String(window.localStorage?.getItem(GATE_ACTOR_KEY) || '').trim()
}

function rememberGateActor(value) {
  try {
    window.localStorage?.setItem(GATE_ACTOR_KEY, value)
  } catch {
    // 隐私模式下 localStorage 不可写：只影响下次预填，不影响提交。
  }
}

function gateSubjectOf(run) {
  if (!run) return ''
  if (run.kind === 'curated') return run.subjectKey || ''
  return run.stateKey || run.subjectKey || ''
}

function newRequestId() {
  const uuid = window.crypto?.randomUUID?.()
  return uuid || `gate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function gateReasonList(reasons) {
  const list = el('ul', { className: 'quality-details' })
  for (const reason of reasons) {
    list.append(
      el('li', {
        className: reason.severity === 'warn' ? 'quality-warn' : 'quality-block',
        textContent: `${reason.severity === 'warn' ? '提示' : '阻塞'}：${reason.message}`,
      }),
    )
  }
  return list
}

async function gateAction(action, run, button) {
  const actorInput = $('gate-actor')
  const actor = String(actorInput?.value || '').trim()
  if (!actor) {
    setHint('门禁操作需要填写操作人（仅用于留痕，不做权限校验）')
    actorInput?.focus()
    return
  }
  rememberGateActor(actor)
  button.disabled = true
  try {
    const body = {
      subject: gateSubjectOf(run),
      actor,
      requestId: newRequestId(),
      runId: run.id || '',
    }
    const result = await bridge.post(`/gates/${action}`, body)
    const nextState = result?.gate?.state || 'draft'
    setHint(`门禁已更新：${GATE_STATE_LABEL[nextState] || nextState}`, 'muted')
    await loadRuns()
    if (state.selected) await loadRun(state.selected)
  } catch (error) {
    const reasons = (error.data?.detail?.reasons || []).map((reason) => reason.message).join('；')
    setHint(reasons ? `${error.message}：${reasons}` : error.message)
    if (state.selected) await loadRun(state.selected)
  } finally {
    button.disabled = false
  }
}

function gateActionButton(label, action, run, primary = false) {
  const button = el('button', {
    className: primary ? 'tb-btn tb-btn-sm' : 'tb-btn tb-btn-ghost tb-btn-sm',
    type: 'button',
    textContent: label,
  })
  button.addEventListener('click', () => void gateAction(action, run, button))
  return button
}

function renderGate(run) {
  if (!run) return null
  const gate = run.gate || { state: 'draft', rev: 0, reasons: [] }
  const gateState = GATE_STATE_LABEL[gate.state] ? gate.state : 'draft'
  const block = el('div', { className: 'quality-block gate-block' })
  const head = el('div', { className: 'quality-head' }, [
    el('span', { className: 'quality-title', textContent: '门禁状态' }),
    el('span', { className: GATE_STATE_CHIP[gateState], textContent: GATE_STATE_LABEL[gateState] }),
    el('span', { className: 'tb-muted tb-small', textContent: `rev ${gate.rev || 0}` }),
  ])
  block.append(head)

  const reasons = Array.isArray(gate.reasons) ? gate.reasons : []
  if (reasons.length) {
    const blocking = reasons.filter((reason) => reason.severity !== 'warn')
    block.append(
      el('div', {
        className: 'quality-row',
        textContent: blocking.length
          ? `阻塞原因 ${blocking.length} 条，提示 ${reasons.length - blocking.length} 条`
          : `提示 ${reasons.length} 条（无阻塞）`,
      }),
    )
    block.append(gateReasonList(reasons))
  } else if (gateState === 'draft') {
    block.append(
      el('div', {
        className: 'quality-note',
        textContent: '草案：运行结束后由策展审核，stable 需要 curated N/N 与 executed 覆盖率证据。',
      }),
    )
  }

  const evidence = gate.evidence || {}
  const generated = evidence.generated || null
  const curated = evidence.curated || null
  const rows = []
  if (generated) {
    const coverage = generated.coverage || {}
    rows.push([
      '生成证据',
      `${generated.runId}${Number.isFinite(coverage.ratio) ? ` · ${(coverage.ratio * 100).toFixed(1)}%` : ''}${
        coverage.basis ? ` · ${coverage.basis}` : ''
      }`,
    ])
  }
  if (curated) {
    rows.push([
      'curated 证据',
      `${curated.runId} · ${curated.expected || 0} 例 · ${curated.status || '-'}`,
    ])
  }
  if (gate.artifact?.scriptHash) rows.push(['脚本指纹', gate.artifact.scriptHash])
  if (gate.invalidatedReason) rows.push(['失效原因', gate.invalidatedReason])
  for (const [label, value] of rows) {
    block.append(
      el('div', { className: 'quality-row' }, [
        el('span', { textContent: `${label}：` }),
        el('code', { textContent: String(value) }),
      ]),
    )
  }

  const actions = el('div', { className: 'detail-actions gate-actions' })
  const actorInput = el('input', {
    id: 'gate-actor',
    className: 'tb-input gate-actor',
    placeholder: '操作人',
    spellcheck: 'false',
  })
  actorInput.value = gateActor()
  actions.append(actorInput)
  if (gateState === 'draft') actions.append(gateActionButton('审核通过', 'review', run))
  if (gateState === 'reviewed')
    actions.append(gateActionButton('晋升 stable', 'promote', run, true))
  if (gateState === 'stable') actions.append(gateActionButton('回滚为 reviewed', 'rollback', run))
  block.append(actions)

  if (run.runReportPath) {
    block.append(
      el('div', { className: 'quality-row' }, [
        el('span', { textContent: '运行报告：' }),
        el('code', { textContent: run.runReportPath }),
      ]),
    )
  }
  const failures = Array.isArray(run.failures) ? run.failures : []
  if (failures.length) {
    const list = el('ul', { className: 'quality-details' })
    const suspected = failures.filter(
      (failure) => failure.category === 'PRODUCT_BUG_SUSPECTED',
    ).length
    for (const failure of failures) {
      const evidence = [
        failure.reason,
        failure.stepId ? `step ${failure.stepId}` : '',
        failure.tracePath || failure.hasTrace ? 'trace' : '',
        failure.errorContextPath || failure.hasErrorContext ? 'errorContext' : '',
      ].filter(Boolean)
      list.append(
        el('li', {
          className: failure.category === 'PRODUCT_BUG_SUSPECTED' ? 'quality-warn' : '',
          textContent: `${failure.category || 'UNKNOWN'}${failure.owner ? `（${failure.owner}）` : ''}：${
            failure.testTitle || '-'
          }${evidence.length ? ` · ${evidence.join(' / ')}` : ''}`,
        }),
      )
    }
    block.append(
      el('div', {
        className: 'quality-row',
        textContent: `失败分类（${failures.length}）${
          suspected ? ` · 疑似产品 bug ${suspected} 个待人工复核` : ''
        }`,
      }),
    )
    block.append(list)
  }
  return block
}
