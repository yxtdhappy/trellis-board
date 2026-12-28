import fs from 'node:fs'
import path from 'node:path'
import { createPlugin } from '../../../../../packages/server/plugins/sdk.js'

/**
 * 测试用 acp.dispatch provider。
 *
 * 行为由调用参数里的 prompt 决定：
 * - 若 prompt 含 `最终产物文件: <abs>` 或 `把 Markdown 计划写入 \`<abs>\``，落盘一份
 *   fake spec / outline；
 * - 若 prompt 含 `{"outcome":`，把这段 JSON 作为 assistant 文本写进 summary（Healer）；
 * - 失败开关来自 provider 的 config.failGeneration / failHeal。
 * runs.get 立刻返回终态，避免测试等待。
 */
export default createPlugin({
  name: 'fake-acp-provider',
  version: '1.0.0',
  apiVersion: 1,
  permissions: ['capabilities:provide'],

  async onStart(ctx, config = {}) {
    const history = []
    ctx.capabilities.register('acp.dispatch', {
      'status.get': async () => ({ active: [] }),
      'runs.start': async (params = {}) => {
        const prompt = String(params.prompt || '')
        const runId = `fake-${history.length + 1}`
        const label = String(params.label || '')
        const isHeal =
          /Playwright Test Healer/.test(prompt) ||
          (/"outcome"\s*:/.test(prompt) && !/最终产物文件/.test(prompt))
        const isPlanner = /planner_save_plan/.test(prompt) || /planner_setup_page/.test(prompt)
        // 按 CASE 指定提前退出结果，用于「部分 blocked + 部分生成成功」的混合场景。
        const perCaseOutcome = (text) => {
          const map = config.generatorOutcomeByCase
          if (!map || typeof map !== 'object') return ''
          const matched = /CASE：(CASE-\d+)/.exec(text)
          return matched ? String(map[matched[1]] || '') : ''
        }
        let status = 'succeeded'
        let summary = ''
        let error = ''
        if (isHeal) {
          if (config.failHeal) {
            status = 'failed'
            error = 'heal session failed'
          } else {
            summary =
              config.healOutcome === 'product-bug'
                ? '{"outcome":"product-bug","patchSummary":"","fixmeReason":"实测 500 vs 预期 200"}'
                : config.healOutcome === 'blocked'
                  ? '{"outcome":"blocked","patchSummary":"","fixmeReason":""}'
                  : '{"outcome":"spec-fixed","patchSummary":"修正 locator 等待","fixmeReason":""}'
          }
        } else if (isPlanner) {
          if (config.failPlanner) {
            status = 'failed'
            error = 'planner session failed'
          } else {
            const match = /写入\s*`([^`]+\.md)`/.exec(prompt)
            if (match) {
              fs.mkdirSync(path.dirname(match[1]), { recursive: true })
              fs.writeFileSync(
                match[1],
                config.outlineContent ||
                  '# Agent 生成大纲\n\n### CASE-001 列表筛选\n\n- automatable\n\n### CASE-002 双会话审批\n\n- unsupported\n\n### CASE-003 主观判断\n\n- 手工\n',
                'utf8',
              )
            } else {
              status = 'failed'
              error = 'prompt 未指定大纲路径'
            }
          }
        } else if (/批量固化/.test(prompt)) {
          if (config.failGeneration) {
            status = 'failed'
            error = 'generator batch session failed'
          } else {
            const batchResults = []
            let batchIndex = 0
            const entryRe = /---\s*CASE\s+\d+:\s*(CASE-\d+)[^\n]*\n最终产物文件[:：]\s*(\S+)/gi
            let entryMatch = entryRe.exec(prompt)
            while (entryMatch) {
              const caseId = entryMatch[1].toUpperCase()
              const specFile = entryMatch[2]
              const outcome = config.generatorOutcomeByCase?.[caseId] || 'generated'
              const timeoutAfter = Number(config.batchTimeoutAfterCases) || 0
              const customSource =
                typeof config.batchSpecSourceByCase?.[caseId] === 'string'
                  ? config.batchSpecSourceByCase[caseId]
                  : typeof config.generatorSpecSource === 'string'
                    ? config.generatorSpecSource
                    : null
              if (timeoutAfter > 0 && batchIndex >= timeoutAfter) {
                // 模拟会话超时：后面的 CASE 没来得及写盘。
              } else if (customSource !== null && outcome === 'generated') {
                fs.mkdirSync(path.dirname(specFile), { recursive: true })
                fs.writeFileSync(specFile, customSource, 'utf8')
                batchResults.push({ id: caseId, outcome: 'generated', reason: '' })
              } else if (outcome === 'product-bug' || outcome === 'precondition-unmet') {
                batchResults.push({
                  id: caseId,
                  outcome,
                  reason: `批量中 ${caseId} 提前退出（${outcome}）`,
                })
              } else {
                fs.mkdirSync(path.dirname(specFile), { recursive: true })
                fs.writeFileSync(
                  specFile,
                  `// fake batch spec for ${caseId}\nimport { test } from '@playwright/test'\ntest('${caseId} case', async () => {})\n`,
                  'utf8',
                )
                batchResults.push({ id: caseId, outcome: 'generated', reason: '' })
              }
              batchIndex += 1
              entryMatch = entryRe.exec(prompt)
            }
            if (Number(config.batchTimeoutAfterCases) > 0) {
              status = 'timeout'
              error = 'Agent 运行超时'
            } else {
              summary = JSON.stringify({ cases: batchResults })
            }
          }
        } else if (/最终产物文件：|最终产物文件:/.test(prompt)) {
          const match = /最终产物文件[:：]\s*(\S+)/.exec(prompt)
          if (config.failGeneration) {
            status = 'failed'
            error = 'generator session failed'
          } else if (perCaseOutcome(prompt)) {
            summary = `{"outcome":"${perCaseOutcome(prompt)}","reason":"按 CASE 指定的提前退出（测试夹具）"}`
          } else if (config.generatorOutcome === 'product-bug') {
            summary = '{"outcome":"product-bug","reason":"maxlength 截断导致超长校验不可达"}'
          } else if (config.generatorOutcome === 'precondition-unmet') {
            summary = '{"outcome":"precondition-unmet","reason":"测试数据不足两页且禁止改 seed"}'
          } else if (match) {
            fs.mkdirSync(path.dirname(match[1]), { recursive: true })
            const body =
              typeof config.generatorSpecSource === 'string'
                ? config.generatorSpecSource
                : `// fake spec for ${label}\nimport { test } from '@playwright/test'\ntest('case', async () => {})\n`
            fs.writeFileSync(match[1], body, 'utf8')
          }
        }
        // hang：runs.get 一直返回 running，直到 runs.cancel 把它改成 cancelled（测取消链路）。
        if (config.hang && !isHeal && !isPlanner && status === 'succeeded') status = 'running'
        history.push({ runId, label, status, error, summary, prompt, params })
        return { runId, label, status, started: true }
      },
      'runs.get': async ({ runId } = {}) => {
        const record = history.find((item) => item.runId === runId)
        if (!record) return null
        return {
          runId: record.runId,
          label: record.label,
          status: record.status,
          error: record.error || '',
          summary: record.summary || '',
        }
      },
      'runs.cancel': async ({ runId } = {}) => {
        const record = history.find((item) => item.runId === runId)
        if (record) record.status = 'cancelled'
        return { cancelled: true }
      },
    })
    // history 暴露给测试断言（通过 capability 的 runs.get 读不到时，用 plugin 自己的 http 路由）。
    ctx.http.route('GET', '/history', async () => ({ history }))
  },
})
