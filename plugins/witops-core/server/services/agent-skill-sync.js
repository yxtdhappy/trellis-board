import fs from 'node:fs'
import path from 'node:path'

const RECONCILE_INTERVAL_MS = 5 * 60 * 1000
const SKILL_NAME = 'witops-workitem'

function readFiles(root) {
  const files = []
  const walk = (directory, prefix = '') => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        walk(full, relative)
      } else if (entry.isFile()) {
        files.push({ path: relative, content: fs.readFileSync(full, 'utf8') })
      }
    }
  }
  walk(root)
  return files.sort((left, right) => left.path.localeCompare(right.path, 'en'))
}

export function createAgentSkillSync({ ctx, skillDir, logger = ctx.log }) {
  let inFlight = null
  let queuedReason = null
  let stopped = false
  let status = {
    skill: SKILL_NAME,
    lastAttemptAt: null,
    lastCompletedAt: null,
    lastReason: null,
    lastResult: null,
    lastError: null,
  }

  async function run(reason) {
    if (stopped) throw new Error('Agent skill 同步已停止')
    status = { ...status, lastAttemptAt: new Date().toISOString(), lastReason: reason }
    try {
      if (typeof ctx.agentSkills?.reconcile !== 'function') {
        throw new Error('当前 Board 插件宿主不支持 Agent skill 安装')
      }
      const result = await ctx.agentSkills.reconcile({
        skill: SKILL_NAME,
        files: readFiles(skillDir),
      })
      if (stopped) throw new Error('Agent skill 同步已停止')
      status = {
        ...status,
        lastCompletedAt: new Date().toISOString(),
        lastResult: result,
        lastError: null,
      }
      logger.info?.('Agent skill 同步完成', {
        reason,
        repositories: result.repositories,
        summary: result.summary,
      })
      return result
    } catch (error) {
      status = {
        ...status,
        lastCompletedAt: new Date().toISOString(),
        lastError: String(error?.message || error).slice(0, 240),
      }
      logger.warn?.('Agent skill 同步失败', { reason, message: status.lastError })
      throw error
    }
  }

  async function reconcile(reason = 'manual') {
    if (stopped) throw new Error('Agent skill 同步已停止')
    if (inFlight) {
      queuedReason = reason
      return inFlight
    }
    inFlight = run(reason)
    try {
      return await inFlight
    } finally {
      inFlight = null
      if (queuedReason) {
        const nextReason = queuedReason
        queuedReason = null
        void reconcile(nextReason).catch(() => {})
      }
    }
  }

  function start({ reconcileOnStart = true } = {}) {
    if (stopped) return
    if (reconcileOnStart) void reconcile('startup').catch(() => {})
    for (const eventName of ['repositories.changed', 'repository.added', 'repository.removed']) {
      const dispose = ctx.events.on(eventName, () => {
        void reconcile(eventName).catch(() => {})
      })
      ctx.effect(dispose)
    }
    const timer = ctx.schedule.every(RECONCILE_INTERVAL_MS, () => reconcile('interval'))
    ctx.effect(() => ctx.schedule.cancel(timer))
    ctx.effect(() => stop())
  }

  function stop() {
    stopped = true
    queuedReason = null
  }

  return {
    start,
    reconcile,
    stop,
    status: () => ({ ...status, installing: Boolean(inFlight) }),
  }
}
