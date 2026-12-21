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
        const isHeal = /"outcome"\s*:/.test(prompt)
        const isPlanner = /planner_save_plan/.test(prompt) || /planner_setup_page/.test(prompt)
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
        } else if (/最终产物文件：|最终产物文件:/.test(prompt)) {
          const match = /最终产物文件[:：]\s*(\S+)/.exec(prompt)
          if (config.failGeneration) {
            status = 'failed'
            error = 'generator session failed'
          } else if (match) {
            fs.mkdirSync(path.dirname(match[1]), { recursive: true })
            fs.writeFileSync(
              match[1],
              `// fake spec for ${label}\nimport { test } from '@playwright/test'\ntest('case', async () => {})\n`,
              'utf8',
            )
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
