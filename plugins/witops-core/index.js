import { createPlugin } from '@trellis-board/server/plugins/sdk.js'
import { startWitopsCore } from './server/services/core.js'

export default createPlugin({
  name: 'witops-core',
  version: '2.2.0',
  apiVersion: 1,
  permissions: [
    'capabilities:provide',
    'tasks:read',
    'tasks:write',
    'store',
    'events',
    'http:route',
    'panels',
    'schedule',
    'runs:read',
    'runs:write',
    'secrets:read',
    'secrets:write',
    'capabilities:call',
    'agent-skills:write',
    'tasks:read:all',
    'external:read',
    'external:write',
  ],

  async onStart(ctx, rawConfig) {
    await startWitopsCore(ctx, rawConfig)
  },
})
