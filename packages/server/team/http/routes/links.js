import { authorizeProject, CAPABILITIES } from '../../permissions.js'
import { ERROR_CODES, teamError } from '../../errors.js'
import { readJsonBody, routeMatch, sendJson } from '../common.js'
import {
  claimExternalRef,
  findExternalRef,
  listExternalRefs,
  releaseExternalRef,
  repointExternalRef,
  unbindExternalRef,
} from '../../external-refs/service.js'

export function createExternalRefRoutes(ctx) {
  const { db, requireActor } = ctx

  function writeAccess(actor, projectId) {
    return authorizeProject(actor, projectId, CAPABILITIES.WRITE_TASK, { db })
  }

  function viewAccess(actor, projectId) {
    return authorizeProject(actor, projectId, CAPABILITIES.VIEW, { db })
  }

  async function handleExternalRefs(request, response, url) {
    const { pathname } = url
    if (!pathname.startsWith('/api/external-refs')) return false
    const actor = requireActor(request)

    // 裁决类路由由 links-resolve.js 负责，这里直接放行，避免提前抛 404。
    if (
      pathname === '/api/external-refs/conflicts' ||
      pathname === '/api/external-refs/resolve' ||
      pathname === '/api/external-refs/sweep'
    ) {
      return false
    }

    if (pathname === '/api/external-refs/find' && request.method === 'GET') {
      const namespace = String(url.searchParams.get('namespace') || '')
      const ref = String(url.searchParams.get('ref') || '')
      const projectId = String(url.searchParams.get('projectId') || '')
      if (projectId) viewAccess(actor, projectId)
      const link = findExternalRef(db, { namespace, ref })
      if (link && projectId && link.projectId !== projectId) {
        throw teamError(404, ERROR_CODES.NOT_FOUND, '外部关联不存在')
      }
      sendJson(response, 200, { link })
      return true
    }

    if (pathname === '/api/external-refs' && request.method === 'GET') {
      const projectId = String(url.searchParams.get('projectId') || '')
      if (!projectId) throw teamError(400, ERROR_CODES.INVALID_INPUT, '缺少 projectId')
      viewAccess(actor, projectId)
      const items = listExternalRefs(db, {
        projectId,
        namespace: String(url.searchParams.get('namespace') || '') || undefined,
        taskUid: String(url.searchParams.get('taskUid') || '') || undefined,
        state: String(url.searchParams.get('state') || '') || undefined,
      })
      sendJson(response, 200, { items, total: items.length })
      return true
    }

    if (pathname === '/api/external-refs/claim' && request.method === 'POST') {
      const body = await readJsonBody(request)
      writeAccess(actor, String(body.projectId || ''))
      const result = claimExternalRef(db, {
        namespace: body.namespace,
        ref: body.ref,
        projectId: body.projectId,
        taskSpaceId: body.taskSpaceId,
        taskUid: body.taskUid,
        taskKey: body.taskKey ?? null,
        payload: body.payload ?? null,
        ownerPluginId: body.ownerPluginId ?? null,
        ttlSeconds: body.ttlSeconds ?? null,
        actorUserId: actor.userId,
      })
      sendJson(response, result.created ? 201 : 200, { link: result.link, created: result.created })
      return true
    }

    if (pathname === '/api/external-refs/release' && request.method === 'POST') {
      const body = await readJsonBody(request)
      const link = body.reservationId
        ? null
        : findExternalRef(db, { namespace: body.namespace, ref: body.ref })
      if (link) writeAccess(actor, link.projectId)
      else if (body.projectId) writeAccess(actor, String(body.projectId))
      const result = releaseExternalRef(db, {
        reservationId: body.reservationId,
        actorUserId: actor.userId,
      })
      sendJson(response, 200, result)
      return true
    }

    if (pathname === '/api/external-refs/unbind' && request.method === 'POST') {
      const body = await readJsonBody(request)
      const existing = db
        .prepare(`SELECT * FROM task_external_ref WHERE id = ?`)
        .get(String(body.id || ''))
      if (!existing) throw teamError(404, ERROR_CODES.NOT_FOUND, '外部关联不存在')
      writeAccess(actor, existing.project_id)
      const result = unbindExternalRef(db, { id: body.id, actorUserId: actor.userId })
      sendJson(response, 200, result)
      return true
    }

    if (pathname === '/api/external-refs/repoint' && request.method === 'POST') {
      const body = await readJsonBody(request)
      const existing = db
        .prepare(`SELECT * FROM task_external_ref WHERE id = ?`)
        .get(String(body.id || ''))
      if (!existing) throw teamError(404, ERROR_CODES.NOT_FOUND, '外部关联不存在')
      writeAccess(actor, existing.project_id)
      const result = repointExternalRef(db, {
        id: body.id,
        taskUid: body.taskUid,
        taskKey: body.taskKey ?? null,
        projectId: body.projectId ?? null,
        taskSpaceId: body.taskSpaceId ?? null,
        actorUserId: actor.userId,
      })
      sendJson(response, 200, result)
      return true
    }

    const taskMatch = routeMatch(pathname, /^\/api\/external-refs\/task\/([^/]+)$/)
    if (taskMatch && request.method === 'GET') {
      const projectId = String(url.searchParams.get('projectId') || '')
      if (!projectId) throw teamError(400, ERROR_CODES.INVALID_INPUT, '缺少 projectId')
      viewAccess(actor, projectId)
      const items = listExternalRefs(db, { projectId, taskUid: taskMatch[0] })
      sendJson(response, 200, { items, total: items.length })
      return true
    }

    throw teamError(404, ERROR_CODES.NOT_FOUND, '接口不存在')
  }

  return { handleExternalRefs }
}
