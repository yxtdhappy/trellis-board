import { buildTarget, jobPath, text } from './client.js'

export function createArtifactsApi(transport) {
  async function listArtifacts(name, number) {
    const data = (
      await transport.request('GET', `${buildTarget(name, number)}/api/json`, {
        query: { tree: 'number,artifacts[fileName,relativePath,displayPath],url' },
      })
    ).json()
    const buildNumber = data?.number ?? number ?? null
    return {
      job: name,
      number: buildNumber,
      artifacts: (data?.artifacts ?? []).map((artifact) => ({
        fileName: text(artifact?.fileName),
        relativePath: text(artifact?.relativePath),
        displayPath: text(artifact?.displayPath) || text(artifact?.relativePath),
        size: Number.isFinite(artifact?.size) ? artifact.size : null,
        downloadPath: `${jobPath(name)}/${encodeURIComponent(buildNumber)}/artifact/${text(
          artifact?.relativePath,
        )
          .split('/')
          .map((segment) => encodeURIComponent(segment))
          .join('/')}`,
      })),
    }
  }

  async function fetchArtifact(name, number, artifactPath) {
    const relative = text(artifactPath)
    if (!relative) throw new JenkinsError('缺少产物路径', { code: 1002 })
    const encoded = relative
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/')
    const target = `${buildTarget(name, number)}/artifact/${encoded}`
    const response = await transport.request('GET', target, { retry: 0 })
    return {
      job: name,
      number: number ?? null,
      path: relative,
      contentType: response.contentType || 'application/octet-stream',
      size: Buffer.byteLength(response.text, 'utf8'),
      base64: Buffer.from(response.text, 'binary').toString('base64'),
    }
  }

  return { listArtifacts, fetchArtifact }
}
