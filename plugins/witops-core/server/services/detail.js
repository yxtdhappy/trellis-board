/**
 * 平台工作项详情的公共读取与字段补齐。
 *
 * 面板弹窗与任务下发共用同一套接口回退顺序，避免两处口径分叉：
 * 统一详情 `nodeTask/detail` 优先，平台没有该接口时回退 `story/detail`（需求）或 `task/detail`。
 * 列表字段（编号/状态/优先级/负责人/需求归属/链接）仍由 `index.js` 的 `normalizeItem` 统一，
 * 这里只补充列表里没有的详情字段。
 */
import { calendarDate, detailOf, numberOrNull, pick, text } from './util.js'

/** 平台工作项类型；`1` 是发版单，面板与下发都不处理。 */
export const ITEM_KINDS = {
  0: { kind: 'workOrder', label: '工单' },
  1: { kind: 'release', label: '发版单' },
  2: { kind: 'bug', label: '缺陷' },
  3: { kind: 'requirement', label: '需求' },
  4: { kind: 'task', label: '任务' },
}

/** 允许查询详情的类型（与 `ALLOWED_TYPES` 一致）。 */
export const DETAIL_TYPES = [0, 2, 3, 4]

/** 查询参数里的类型码：非法值返回 null，由调用方回 400。 */
export function detailType(value) {
  const type = numberOrNull(value)
  return DETAIL_TYPES.includes(type) ? type : null
}

export function kindOf(type) {
  return ITEM_KINDS[type] ?? { kind: 'task', label: `类型 ${type}` }
}

/**
 * 拉取工作项详情。
 *
 * 返回 `{ detail, source }`；`source` 标明命中的接口，便于面板/日志区分回退。
 * 鉴权失败（会话过期或插件错误码 1001）直接抛出，其余错误继续尝试下一个接口——
 * 与修改前的 `dispatch.js` 行为保持一致。
 */
export async function fetchDetail({ session, client, type, id }) {
  const typeCode = Number(type)
  const idText = text(id)
  if (!idText) return null
  const attempts = [
    {
      source: 'nodeTaskDetail',
      request: (token) => client.nodeTaskDetail({ id: idText, type: typeCode }, { token }),
    },
    ...(typeCode === 3
      ? [
          {
            source: 'storyDetail',
            request: (token) => client.story({ id: idText, type: 3 }, { token }),
          },
        ]
      : [
          {
            source: 'taskDetail',
            request: (token) => client.detail({ id: idText, type: typeCode }, { token }),
          },
        ]),
  ]
  for (const attempt of attempts) {
    try {
      const raw = await session.authorized(attempt.request)
      const detail = detailOf(raw)
      if (detail && Object.keys(detail).length) return { detail, source: attempt.source }
    } catch (error) {
      if (error?.authExpired || error?.code === 1001) throw error
      // 平台旧版本可能没有统一详情接口，继续尝试下一个。
    }
  }
  return null
}

/**
 * 附件字段在不同接口下叫法不同，值可能是字符串或对象。
 * 平台只给名称时 `url` 为空，面板只渲染名称。
 */
export function normalizeAttachments(detail) {
  const source = pick(detail, 'annexResps', 'annexReqList', 'attachments')
  if (!Array.isArray(source)) return []
  return source
    .map((item) => {
      if (typeof item === 'string') {
        const name = text(item)
        return name ? { name, url: '' } : null
      }
      const name = text(item?.name ?? item?.fileName ?? item?.title)
      const url = text(pick(item, 'url', 'fileUrl', 'downloadUrl', 'downLoadUrl', 'path'))
      if (!name && !url) return null
      return { name: name || url, url }
    })
    .filter(Boolean)
}

/** 详情页独有、列表页不返回的字段。 */
export function detailExtras(detail) {
  return {
    description: String(pick(detail, 'description', 'content', 'remark') || '').trim(),
    attachments: normalizeAttachments(detail),
    expectHour: numberOrNull(pick(detail, 'expectHour')),
    creator: text(pick(detail, 'createUserName', 'creatorName')),
    createdAt: calendarDate(pick(detail, 'createTime', 'createdTime')),
    env: text(pick(detail, 'envDicConfigName', 'envName')),
  }
}
