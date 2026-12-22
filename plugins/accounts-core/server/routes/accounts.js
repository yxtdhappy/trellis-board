import { guard, respond } from '../http.js'

export function registerAccountRoutes(ctx, service) {
  ctx.http.route(
    'GET',
    '/presets',
    guard(async () => respond(200, { presets: service.presetViews() })),
  )

  ctx.http.route(
    'GET',
    '/status',
    guard(async () => respond(200, await service.status())),
  )

  ctx.http.route(
    'GET',
    '/accounts',
    guard(async () => respond(200, { accounts: await service.accountViews() })),
  )

  ctx.http.route(
    'POST',
    '/accounts',
    guard(async (request) => {
      const saved = await service.saveAccount(request.json() ?? {})
      return respond(200, { ok: true, account: saved.account, created: saved.created })
    }),
  )

  ctx.http.route(
    'DELETE',
    '/accounts',
    guard(async (request) => respond(200, await service.deleteAccount(request.json() ?? {}))),
  )

  ctx.http.route(
    'POST',
    '/accounts/password',
    guard(async (request) => respond(200, await service.savePassword(request.json() ?? {}))),
  )

  ctx.http.route(
    'DELETE',
    '/accounts/password',
    guard(async (request) => respond(200, await service.clearPassword(request.json() ?? {}))),
  )
}
