import { guard, respond } from '../http.js'

export function registerSystemRoutes(ctx, service) {
  ctx.http.route(
    'GET',
    '/systems',
    guard(async () => respond(200, { systems: await service.systemViews() })),
  )

  ctx.http.route(
    'POST',
    '/systems',
    guard(async (request) => {
      const saved = await service.saveSystem(request.json() ?? {})
      return respond(200, { ok: true, system: saved.system })
    }),
  )

  ctx.http.route(
    'DELETE',
    '/systems',
    guard(async (request) => respond(200, await service.deleteSystem(request.json() ?? {}))),
  )
}
