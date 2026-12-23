export function registerRoutes(ctx, api) {
  const {
    ASSETS, fs, path, PANEL_DIR, defaultsResult, listOutlines, config, generateOutline,
    saveOutline, resolveBatch, associateOutline, listBindings, listRuns, maxRuns, startRun,
    summaryOf, runs, text, taskRequirementRef, cancelRun, resumeRun, healRun, startHealJob, healJobResult, groups, groupSummary, startRegression,
    getRegression, cancelRegression, regressionPreflight, settingsResult, setSettings,
    startOutlineJob, outlineJobResult, curatedPreflightResult, startCuratedRun, generationQueue,
    gateApi,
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
        tasks: tasks.map((task) => {
          const meta = task.meta && typeof task.meta === 'object' ? task.meta : {}
          const { requirementId, requirementCode } = taskRequirementRef(task)
          return {
            taskKey: task.taskKey,
            projectId: task.projectId,
            projectName: task.projectName,
            relativeDir: task.relativeDir,
            title: task.title,
            status: task.status,
            archived: task.archived || task.relativeDir.startsWith('archive/'),
            requirementId,
            requirementCode,
            route:
              text(meta.route) ||
              text(meta.targetRoute) ||
              text(meta.scenarioCopilot?.route) ||
              text(meta.scenario?.route),
            binding: bindings.get(task.taskKey) ?? null,
          }
        }),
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

    // 显式包成 { body }：cancelRun 的返回值带 status 字段，裸返回会被宿主当成
    // { status, body } HTTP 信封，导致 cancelled 字段丢失。
    ctx.http.route('POST', '/cancel', async (request) => ({
      body: cancelRun(request.json().id),
    }))

    ctx.http.route('POST', '/runs/resume', async (request) => ({
      run: await resumeRun(request.json()),
    }))

    // Healer 入口：传 { async: true } 返回 202 任务号供面板轮询（绕开宿主 30s http/request 超时）；
    // 否则保持同步语义返回 { outcome, patchSummary, fixmeReason }。
    ctx.http.route('POST', '/runs/heal', async (request) => {
      try {
        const body = request.json() ?? {}
        if (body.async === true) return { status: 202, body: startHealJob(body) }
        return await healRun(body)
      } catch (error) {
        return {
          status: Number.isInteger(error?.status) ? error.status : 400,
          body: { error: error?.message || String(error), code: error?.code ?? null },
        }
      }
    })

    ctx.http.route('GET', '/runs/heal', async (request) => {
      try {
        return healJobResult(request.query?.id)
      } catch (error) {
        return {
          status: Number.isInteger(error?.status) ? error.status : 404,
          body: { error: error?.message || String(error), code: error?.code ?? null },
        }
      }
    })

    ctx.http.route('GET', '/regressions', async (request) => {
      if (request.query?.id) return { group: await getRegression(request.query.id) }
      return {
        groups: [...groups.values()]
          .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
          .map(groupSummary),
      }
    })

    // curated 预检失败要带出 problems（PluginError 默认只会变成 500 裸消息）。
    const curatedRun = (input) => {
      try {
        return { status: 202, body: { run: summaryOf(startCuratedRun(input)) } }
      } catch (error) {
        return {
          status: 400,
          body: {
            error: error?.message || String(error),
            code: error?.code ?? null,
            detail: error?.detail ?? null,
          },
        }
      }
    }

    ctx.http.route('POST', '/regressions', async (request) => {
      const body = request.json() ?? {}
      if (text(body.mode) === 'curated') return curatedRun(body)
      const group = await startRegression(body)
      return { status: 202, body: { group } }
    })

    ctx.http.route('POST', '/regressions/curated', async (request) =>
      curatedRun(request.json() ?? {}),
    )

    ctx.http.route('POST', '/regressions/cancel', async (request) => ({
      group: await cancelRegression(request.json().id),
    }))

    ctx.http.route('POST', '/regressions/preflight', async (request) =>
      regressionPreflight(request.json()),
    )

    // curated 入口预检：已配置的大纲 + spec + playwright，面板「回归」页签读它。
    ctx.http.route('GET', '/curated', async () => curatedPreflightResult())

    // 生成队列快照（大纲任务与 pipeline 共用信号量）。
    ctx.http.route('GET', '/queue', async () => generationQueue.snapshot())

    // 门禁：策略与状态在 gate.js，这里只做 HTTP 装配。宿主路由是精确路径匹配
    // （不支持 `:param`），因此单对象读取用 `?subject=`。
    const gateResult = async (task) => {
      try {
        return { status: 200, body: await task() }
      } catch (error) {
        return {
          status: Number.isInteger(error?.status) ? error.status : 500,
          body: {
            error: error?.message || String(error),
            code: error?.code ?? null,
            detail: error?.detail ?? null,
          },
        }
      }
    }

    ctx.http.route('GET', '/gates', async (request) => {
      const subject = text(request.query?.subject)
      return gateResult(() => (subject ? gateApi.get(subject) : gateApi.list()))
    })

    // 四个门禁入口形状一致：`{subject, actor, requestId?, reason?, runId?}`。
    // `requestId` 也可用 `idempotency-key` 头代替，方便 CI 重试。
    // `evaluate` 把指定运行重新落库为 draft（stable/reviewed 记录只回读不覆盖）。
    for (const action of ['review', 'promote', 'rollback', 'evaluate']) {
      ctx.http.route('POST', `/gates/${action}`, async (request) => {
        let body = {}
        try {
          body = request.json() ?? {}
        } catch {
          return { status: 400, body: { error: '请求体必须是 JSON', code: 'gate-bad-request' } }
        }
        const requestId =
          text(body.requestId) || text(request.headers?.['idempotency-key']) || ''
        return gateResult(() => gateApi[action]({ ...body, requestId }))
      })
    }

}
