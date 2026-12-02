import { JOB_TREE, JOB_DETAIL_TREE, MAX_JOBS, JenkinsError, jobPath, matchesFilter, normalizeJob, statusOf, text } from './client.js'

export function createJobsApi(transport) {
  async function listJobs({ folder = '', recursive = true, filter = [], views = [] } = {}) {
    const viewNames = (Array.isArray(views) ? views : []).map(text).filter(Boolean)
    const jobs = []
    const seen = new Set()
    const pending = viewNames.length
      ? viewNames.map((view) => ({
          requestPath: `/view/${encodeURIComponent(view)}/api/json`,
          view,
          depth: 0,
        }))
      : [{ folder: text(folder), depth: 0, view: null }]

    while (pending.length && jobs.length < MAX_JOBS) {
      const current = pending.shift()
      const requestPath =
        current.requestPath ?? `${current.folder ? jobPath(current.folder) : ''}/api/json`
      const response = await transport.request('GET', requestPath, { query: { tree: JOB_TREE } })
      const data = response.json()
      for (const entry of data?.jobs ?? []) {
        const name = text(entry?.fullName) || text(entry?.name)
        if (!name || seen.has(name)) continue
        seen.add(name)
        const isFolder = /folder/i.test(text(entry?._class))
        const job = {
          name,
          shortName: text(entry?.name),
          url: text(entry?.url) || null,
          color: text(entry?.color) || 'grey',
          status: statusOf(entry?.color),
          description: text(entry?.description),
          folder: current.folder ?? '',
          view: current.view ?? null,
          isFolder,
        }
        if (isFolder) {
          if (recursive && current.depth < MAX_FOLDER_DEPTH) {
            pending.push({ folder: name, depth: current.depth + 1, view: current.view ?? null })
          }
          continue
        }
        jobs.push(job)
      }
    }

    return {
      jobs: jobs.filter((job) => matchesFilter(job, filter)).slice(0, MAX_JOBS),
      total: jobs.length,
      ...(viewNames.length ? { views: viewNames } : {}),
    }
  }

  async function getJob(name) {
    const response = await transport.request('GET', `${jobPath(name)}/api/json`, {
      query: { tree: JOB_DETAIL_TREE },
    })
    return normalizeJob(response.json())
  }

  async function listParameterValues(name, parameterName, className) {
    const job = text(name)
    const param = text(parameterName)
    const cls = text(className)
    if (!job || !param || !cls) {
      throw new JenkinsError('需要 job、参数名与参数类名才能取候选值', { code: 1002 })
    }
    const result = await transport.request(
      'GET',
      `${jobPath(job)}/descriptorByName/${encodeURIComponent(cls)}/fillValueItems`,
      { query: { param }, retry: 0 },
    )
    const data = result.json() ?? {}
    const values = (Array.isArray(data.values) ? data.values : [])
      .map((item) => (typeof item === 'string' ? item : text(item?.value ?? item?.name)))
      .filter(Boolean)
    return { job, parameter: param, values }
  }

  return { listJobs, getJob, listParameterValues }
}
