import { createPlugin } from '@trellis-board/server/plugins/sdk.js'
import { startDispatch } from './server/services/dispatch.js'

export default createPlugin({
  name: 'acp-dispatch',
  version: '1.1.0',
  apiVersion: 1,
  permissions: [
    'tasks:read',
    'store',
    'events',
    'events:emit',
    'events:publish',
    'http:route',
    'runs:read',
    'runs:write',
    'panels',
  ],
  onStart: startDispatch,
})
