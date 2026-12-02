import { ERROR_CODES, teamError } from '../../errors.js'
import { readJsonBody, sendJson } from '../common.js'
import { authorizeProject, CAPABILITIES } from '../../permissions.js'
import {
  listExternalRefConflicts,
  resolveExternalRefConflict,
  sweepExpiredReservations,
} from '../../external-refs/reservations.js'

export function createExternalRefResolveRoutes(ctx) {
  const { db, requireActor } = ctx

  function writeAccess(actor, projectId) {
    return authorizeProject(actor, projectId, CAPABILITIES.WRITE_TASK, { db })
  }

  function viewAccess(actor, projectId) {
    return authorizeProject(actor, projectId, CAPABILITIES.VIEW, { db })
  }

  async function handleExternalRefResolve(request, response, url) {
    const { pathname } = url
    if (!pathname.startsWith('/api/external-refs')) return false
    const actor = requireActor(request)

    if (pathname === '/api/external-refs/conflicts' && request.method === 'GET') {
      const projectId = String(url.searchParams.get('projectId') || '')
      if (!projectId) throw teamError(400, ERROR_CODES.INVALID_INPUT, '缺少 projectId')
      viewAccess(actor, projectId)
      const items = listExternalRefConflicts(db, { projectId })
      sendJson(response, 200, { items, total: items.length })
      return true
    }

    if (pathname === '/api/external-refs/resolve' && request.method === 'POST') {
      const body = await readJsonBody(request)
      const existing = db
        .prepare(`SELECT * FROM task_external_ref WHERE id = ?`)
        .get(String(body.id || ''))
      if (!existing) throw teamError(404, ERROR_CODES.NOT_FOUND, '外部关联不存在')
      writeAccess(actor, existing.project_id)
      const result = resolveExternalRefConflict(db, {
        id: body.id,
        action: body.action === 'repoint' ? 'repoint' : 'keep',
        taskUid: body.taskUid ?? null,
        taskKey: body.taskKey ?? null,
        actorUserId: actor.userId,
      })
      sendJson(response, 200, result)
      return true
    }

    if (pathname === '/api/external-refs/sweep' && request.method === 'POST') {
      const body = await readJsonBody(request)
      writeAccess(actor, String(body.projectId || ''))
      const result = sweepExpiredReservations(db)
      sendJson(response, 200, result)
      return true
    }

    return false
  }

  return { handleExternalRefResolve }
}
