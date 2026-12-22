import { createPlugin } from '@trellis-board/server/plugins/sdk.js'
import { startScenario } from './server/services/scenario.js'

export default createPlugin({
  name: 'scenario-copilot',
  version: '0.5.0',
  apiVersion: 1,
  permissions: [
    'capabilities:provide',
    'tasks:read',
    'store',
    'events:emit',
    'events:publish',
    'http:route',
    'panels',
  ],
  onStart: startScenario,
})
