export function registerCredentialCapability(ctx, service) {
  ctx.capabilities.register('accounts.credentials', {
    'accounts.list': async () => ({ accounts: await service.accountViews() }),
    'systems.list': async (params) => ({ systems: await service.listSystems(params) }),
    'credential.resolve': (params) => service.resolveCredential(params),
  })
}
