import { createPlugin } from '@trellis-board/server/plugins/sdk.js'
import { startJenkins } from './server/services/jenkins.js'

export default createPlugin({
  name: 'jenkins-ops',
  version: '1.0.0',
  apiVersion: 1,
  permissions: [
    'http:route',
    'panels',
    'store',
    'secrets:read',
    'secrets:write',
    'capabilities:provide',
    'events',
  ],
  onStart: startJenkins,
})
