import { BUILD_TREE, buildTarget, jobPath, normalizeBuild, positiveInt, queueIdFromLocation, text } from './client.js'

export function createBuildsApi(transport) {
  async function triggerBuild(name, { parameters, wait = false, waitTimeoutMs } = {}) {
    const entries = Object.entries(parameters ?? {}).filter(
      ([key, value]) => text(key) && value !== undefined && value !== null,
    )
    const hasParameters = entries.length > 0
    const body = hasParameters
      ? new URLSearchParams(
          entries.map(([key, value]) => [
            key,
            Array.isArray(value) ? value.join(',') : String(value),
          ]),
        ).toString()
      : null
    const target = `${jobPath(name)}/${hasParameters ? 'buildWithParameters' : 'build'}`
    const response = await transport.post(target, {
      ...(body ? { body, headers: { 'content-type': 'application/x-www-form-urlencoded' } } : {}),
    })
    const location = text(response.headers.location)
    const queueId = queueIdFromLocation(location)
    const result = {
      job: name,
      triggered: true,
      parameterized: hasParameters,
      parameters: hasParameters ? Object.fromEntries(entries) : {},
      queueUrl: location || null,
      queueId,
      buildNumber: null,
    }
    if (wait && queueId) {
      result.buildNumber = await transport.waitForBuild(queueId, { timeoutMs: waitTimeoutMs })
    }
    return result
  }

  async function getBuild(name, number) {
    const response = await transport.request('GET', `${buildTarget(name, number)}/api/json`, {
      query: { tree: BUILD_TREE },
    })
    return { job: name, ...normalizeBuild(response.json()) }
  }

  async function getBuildLog(name, number, { tail } = {}) {
    const response = await transport.request('GET', `${buildTarget(name, number)}/consoleText`)
    const lines = response.text.split('\n')
    const limit = positiveInt(tail, 0)
    const truncated = limit > 0 && lines.length > limit
    return {
      job: name,
      number: number ?? null,
      totalLines: lines.length,
      truncated,
      text: truncated ? lines.slice(-limit).join('\n') : response.text,
    }
  }

  async function stopBuild(name, number) {
    await transport.post(`${buildTarget(name, number)}/stop`)
    return { job: name, number: number ?? null, stopped: true }
  }

  return { triggerBuild, getBuild, getBuildLog, stopBuild }
}
