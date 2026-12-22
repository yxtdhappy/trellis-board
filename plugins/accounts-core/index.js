/**
 * accounts-core：内网 AD 统一账号的唯一可信源。
 *
 * - 账号与系统绑定存 store，密码只落 secrets，任何接口都不回传密码；
 * - 其他插件通过 capability `accounts.credentials` 解析凭据；
 * - 面板负责编辑；jenkins-ops / witops-core 复用 panel/widget/credentials-widget.js。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPlugin } from '@trellis-board/server/plugins/sdk.js'
import { PLUGIN_ID, PLUGIN_VERSION } from './server/config.js'
import { registerAccountRoutes } from './server/routes/accounts.js'
import { registerCredentialCapability } from './server/routes/credentials.js'
import { registerPanelRoutes } from './server/routes/panel.js'
import { registerSystemRoutes } from './server/routes/systems.js'
import { createAccountsService } from './server/services/accounts.js'

const BASE_DIR = path.dirname(fileURLToPath(import.meta.url))

export default createPlugin({
  name: PLUGIN_ID,
  version: PLUGIN_VERSION,
  apiVersion: 1,
  permissions: [
    'http:route',
    'panels',
    'store',
    'secrets:read',
    'secrets:write',
    'capabilities:provide',
  ],

  async onStart(ctx) {
    const service = await createAccountsService({ ctx, config: ctx.config })
    registerAccountRoutes(ctx, service)
    registerSystemRoutes(ctx, service)
    registerCredentialCapability(ctx, service)
    registerPanelRoutes(ctx, BASE_DIR)

    const counts = service.counts()
    ctx.log.info('统一账号已启动', { accounts: counts.accounts, systems: counts.systems })
  },
})
