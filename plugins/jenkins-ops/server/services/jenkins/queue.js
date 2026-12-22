import { JenkinsError, text } from './client.js'

export function createQueueApi(transport) {
  async function listQueue() {
    const data = (
      await transport.request('GET', '/queue/api/json', {
        query: {
          tree: 'items[id,task[name,url],why,inQueueSince,stuck,blocked,buildableStartMilliseconds,cancelable,params]',
        },
      })
    ).json()
    return {
      items: (data?.items ?? []).map((item) => ({
        id: item.id,
        job: text(item?.task?.name),
        url: text(item?.task?.url) || null,
        why: text(item?.why) || null,
        inQueueSince: Number.isFinite(item?.inQueueSince) ? item.inQueueSince : null,
        stuck: item?.stuck === true,
        blocked: item?.blocked === true,
        buildable: item?.buildable === true,
        cancelable: item?.cancelable !== false,
        params: text(item?.params) || null,
      })),
    }
  }

  async function cancelQueue(id) {
    const queueId = text(id)
    if (!queueId) throw new JenkinsError('缺少队列 id', { code: 1002 })
    await transport.post('/queue/cancelItem', { query: { id: queueId } })
    return { id: queueId, cancelled: true }
  }

  return { listQueue, cancelQueue }
}
