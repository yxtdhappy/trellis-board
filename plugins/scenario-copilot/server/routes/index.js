export function registerRoutes(ctx, api) {
  const {
    ASSETS, fs, path, PANEL_DIR, defaultsResult, listOutlines, config, generateOutline,
    startOutlineJob, outlineJobResult,
    saveOutline, resolveBatch, associateOutline, listBindings, listRuns, maxRuns, startRun,
    summaryOf, runs, text, cancelRun, resumeRun, groups, groupSummary, startRegression,
    getRegression, cancelRegression, regressionPreflight, settingsResult, setSettings,
  } = api

    ctx.http.route('GET', '/panel', async () => {
      const [file, type] = ASSETS.get('/panel')
      return {
        status: 200,
        headers: { 'content-type': type },
        body: fs.readFileSync(path.join(PANEL_DIR, file), 'utf8'),
      }
    })
    for (const [route, [file, type]] of ASSETS) {
      if (route === '/panel') continue
      ctx.http.route('GET', route, async () => ({
        status: 200,
        headers: { 'content-type': type },
        body: fs.readFileSync(path.join(PANEL_DIR, file), 'utf8'),
      }))
    }

    ctx.http.route('GET', '/defaults', async () => defaultsResult())

    ctx.http.route('GET', '/settings', async () => settingsResult())
    ctx.http.route('POST', '/settings', async (request) => {
      let body
      try {
        body = request.json()
      } catch {
        return { status: 400, body: { error: '请求体必须是 JSON' } }
      }
      try {
        return await setSettings(body)
      } catch (error) {
        return { status: 400, body: { error: error.message, code: error.code ?? null } }
      }
    })

    ctx.http.route('GET', '/outlines', async () => ({ outlines: listOutlines(config) }))

    // 默认异步：宿主对 http/request 的超时是 30s，而单次大纲生成可能要 1~2 分钟。
    // 传 { wait: true } 时保持旧的同步语义（脚本/测试用）。
    ctx.http.route('POST', '/outlines/generate', async (request) => {
      const body = request.json()
      if (body?.wait === true) return generateOutline(body)
      return { status: 202, body: startOutlineJob(body) }
    })

    ctx.http.route('GET', '/outlines/generate', async (request) =>
      outlineJobResult(request.query?.id),
    )

    ctx.http.route('POST', '/outlines/save', async (request) => saveOutline(request.json()))

    ctx.http.route('POST', '/outlines/resolve', async (request) => resolveBatch(request.json()))

    ctx.http.route('POST', '/outlines/associate', async (request) =>
      associateOutline(request.json()),
    )

    ctx.http.route('GET', '/tasks', async () => {
      const tasks = await ctx.tasks.list({ includeArchived: true, scope: 'all' })
      const bindings = await listBindings()
      return {
        tasks: tasks.map((task) => ({
          taskKey: task.taskKey,
          projectId: task.projectId,
          projectName: task.projectName,
          relativeDir: task.relativeDir,
          title: task.title,
          status: task.status,
          archived: task.archived || task.relativeDir.startsWith('archive/'),
          binding: bindings.get(task.taskKey) ?? null,
        })),
      }
    })

    ctx.http.route('GET', '/history', async () => ({
      runs: listRuns({ limit: maxRuns }),
    }))

    ctx.http.route('POST', '/runs', async (request) => {
      const run = await startRun(request.json())
      return { status: 202, body: { run: summaryOf(run), noRun: run.noRun } }
    })

    ctx.http.route('GET', '/run', async (request) => {
      const run = runs.get(text(request.query.id))
      if (!run) throw ctx.error(2004, '运行记录不存在')
      return { run: { ...summaryOf(run), logs: run.logs } }
    })

    ctx.http.route('POST', '/cancel', async (request) => cancelRun(request.json().id))

    ctx.http.route('POST', '/runs/resume', async (request) => ({
      run: await resumeRun(request.json()),
    }))

    ctx.http.route('GET', '/regressions', async (request) => {
      if (request.query?.id) return { group: await getRegression(request.query.id) }
      return {
        groups: [...groups.values()]
          .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
          .map(groupSummary),
      }
    })

    ctx.http.route('POST', '/regressions', async (request) => {
      const group = await startRegression(request.json())
      return { status: 202, body: { group } }
    })

    ctx.http.route('POST', '/regressions/cancel', async (request) => ({
      group: await cancelRegression(request.json().id),
    }))

    ctx.http.route('POST', '/regressions/preflight', async (request) =>
      regressionPreflight(request.json()),
    )

}
