import { WITOPS_AGENT_AUDIT_ACTION } from './witops-agent-audit.js'

export const WITOPS_AGENT_AUDIT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
export const WITOPS_AGENT_AUDIT_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000

export function cleanupWitopsAgentAudit(db, { now = new Date() } = {}) {
  const current = now instanceof Date ? now : new Date(now)
  const cutoff = new Date(current.getTime() - WITOPS_AGENT_AUDIT_RETENTION_MS).toISOString()
  const info = db
    .prepare(`
      DELETE FROM audit_event
      WHERE action = ? AND occurred_at < ?
    `)
    .run(WITOPS_AGENT_AUDIT_ACTION, cutoff)
  return { cutoff, deleted: Number(info.changes || 0) }
}

export function createWitopsAgentAuditRetention({ db, logger = console } = {}) {
  let timer = null
  let started = false

  function run() {
    try {
      const result = cleanupWitopsAgentAudit(db)
      if (result.deleted > 0) {
        logger.info('WitOps Agent 审计保留清理完成', result)
      }
      return result
    } catch (error) {
      logger.warn('WitOps Agent 审计保留清理失败', {
        error: error instanceof Error ? error.message : String(error),
      })
      return { deleted: 0, error: true }
    }
  }

  return {
    start() {
      if (started) return
      started = true
      run()
      timer = setInterval(run, WITOPS_AGENT_AUDIT_CLEANUP_INTERVAL_MS)
      timer.unref?.()
    },
    stop() {
      started = false
      if (timer) clearInterval(timer)
      timer = null
    },
    run,
  }
}
