/**
 * WitOps 作为「外部内容提供方」的适配层。
 *
 * 平台只认 `(namespace, ref)` 两个不透明字符串，WitOps 的全部语义
 * （type 0/2/3/4、业务编号、URL、环境）都收敛在本文件里。
 */
import { normalizeId } from './util.js'

export const DEFAULT_NAMESPACE = 'witops@prod'

export function namespaceOf(config = {}) {
  const value = String(config.externalNamespace || config.namespace || '').trim()
  return value || DEFAULT_NAMESPACE
}

/**
 * WitOps 工作项 → 不透明 ref。
 * 需求（type 3）与缺陷/任务/工单共用一张表，用 kind 前缀区分。
 */
export function refOf({ type, businessId }) {
  const id = normalizeId(businessId)
  if (!id) return null
  const kind = Number(type) === 3 ? 'requirement' : 'workitem'
  return `${kind}:${id}`
}

export function externalEntryOf({ type, businessId, payload = {} }) {
  const ref = refOf({ type, businessId })
  if (!ref) return null
  return { namespace: null, ref, payload: { ...payload, type: Number(type) || null } }
}

export function createProvider({ ctx, config = {} }) {
  const namespace = namespaceOf(config)
  const capability = ctx.external ?? null

  function available() {
    return Boolean(capability && typeof capability.claim === 'function')
  }

  async function claim({
    projectId,
    taskSpaceId,
    taskUid,
    taskKey,
    type,
    businessId,
    payload,
    ttlSeconds,
    archived = false,
  }) {
    if (!available()) return { skipped: true, reason: 'capability_unavailable' }
    const ref = refOf({ type, businessId })
    if (!ref) return { skipped: true, reason: 'invalid_ref' }
    return capability.claim({
      namespace,
      ref,
      projectId,
      taskSpaceId,
      taskUid,
      taskKey,
      payload: { ...payload, type: Number(type) || null },
      ttlSeconds: ttlSeconds ?? null,
      archived: archived === true,
    })
  }

  async function find({ type, businessId }) {
    if (!available()) return null
    const ref = refOf({ type, businessId })
    if (!ref) return null
    const result = await capability.find({ namespace, ref })
    return result?.link ?? null
  }

  async function list({ projectId, state } = {}) {
    if (!available()) return { items: [], total: 0 }
    return capability.list({ namespace, projectId, state })
  }

  async function release(reservationId) {
    if (!available()) return { released: false }
    return capability.release({ reservationId })
  }

  async function unbind(id) {
    if (!available()) return { unbound: false }
    return capability.unbind({ id })
  }

  async function repoint({ id, taskUid, taskKey, projectId, taskSpaceId }) {
    if (!available()) return { repointed: false }
    return capability.repoint({ id, taskUid, taskKey, projectId, taskSpaceId })
  }

  return { namespace, available, claim, find, list, release, unbind, repoint }
}
