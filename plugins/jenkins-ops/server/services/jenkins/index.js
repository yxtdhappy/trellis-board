import { createTransport } from './client.js'
import { createJobsApi } from './jobs.js'
import { createBuildsApi } from './builds.js'
import { createQueueApi } from './queue.js'
import { createArtifactsApi } from './artifacts.js'

export function createJenkinsClient(options = {}) {
  const transport = createTransport(options)
  return {
    ...transport,
    ...createJobsApi(transport),
    ...createBuildsApi(transport),
    ...createQueueApi(transport),
    ...createArtifactsApi(transport),
  }
}

export { JenkinsError } from './client.js'
export { CLIENT_VERSION } from './client.js'
