export function registerRoutes(ctx, api) {
  const {
    PANEL_ASSETS, panelAsset, panelData, splitTaskKey, promptTask, active, config,
    ensureCommand, getLastDiscovery, queue, sessions, shouldDispatch, enqueue, discover,
  } = api

    for (const route of PANEL_ASSETS.keys()) {
      ctx.http.route(
        'GET',
        route,
        async () => panelAsset(route) ?? { status: 404, body: { error: '面板资源缺失' } },
      )
    }
    ctx.http.route('GET', '/panel/data', async () => ({ status: 200, body: await panelData() }))

    ctx.http.route('POST', '/panel/prompt', async (request) => {
      const body = request.json()
      const parsed = splitTaskKey(body.taskKey)
      if (!parsed)
        return { status: 400, body: { error: 'taskKey 必须包含 .trellis/tasks 下的任务目录' } }
      const text = String(body.text ?? '').trim()
      if (!text) return { status: 400, body: { error: 'prompt 不能为空' } }
      if (text.length > 8000) return { status: 400, body: { error: 'prompt 超过 8000 字符' } }
      const task = await ctx.tasks.get({
        repositoryId: parsed.projectId,
        relativeDir: parsed.relativeDir,
      })
      try {
        const result = await promptTask(task, text, { requestedBy: body.requestedBy ?? null })
        return { status: 200, body: { result } }
      } catch (error) {
        return { status: error.status ?? 500, body: { error: error.message } }
      }
    })

    async function cancelRequest(request, { log = false } = {}) {
      const taskKey = request.json()?.taskKey
      const entry = taskKey ? active.get(taskKey) : [...active.values()][0]
      if (!entry) return { status: 404, body: { error: '没有运行中的任务' } }
      entry.client?.cancel()
      if (log) ctx.log.info('收到取消请求', { taskKey: entry.record.taskKey, runId: entry.runId })
      return { status: 200, body: { cancelled: entry.runId } }
    }

    ctx.http.route('POST', '/panel/cancel', async (request) => cancelRequest(request))

    ctx.http.route('GET', '/status', async () => {
      ensureCommand()
      return {
        status: 200,
        body: {
          agent: config.agent,
          command: config.command,
          configured: Boolean(config.command),
          maxConcurrent: config.maxConcurrent,
          runTimeoutMs: config.runTimeoutMs,
          idleTimeoutMs: config.idleTimeoutMs,
          active: [...active.values()].map((item) => ({
            runId: item.runId,
            taskKey: item.record.taskKey,
          })),
          queued: queue.map((task) => task.taskKey),
          sessions: [...sessions.keys()],
          dispatchUnbound: config.dispatchUnbound !== false,
          lastDiscovery: getLastDiscovery(),
          permission: config.permission,
        },
      }
    })

    ctx.http.route('GET', '/executions', async (request) => {
      const limit = Math.min(100, Number(request.query.limit) || 20)
      const runs = await ctx.runs.list({ limit })
      return { status: 200, body: { runs } }
    })

    async function manualDispatch(request) {
      const body = request.json()
      if (body.taskKey) {
        const parsed = splitTaskKey(body.taskKey)
        if (!parsed) {
          return { status: 400, body: { error: 'taskKey 必须包含 .trellis/tasks 下的任务目录' } }
        }
        const task = await ctx.tasks.get({
          repositoryId: parsed.projectId,
          relativeDir: parsed.relativeDir,
        })
        if (task.status !== 'in_progress') {
          return { status: 409, body: { error: `任务状态为 ${task.status}，只派发 in_progress` } }
        }
        if (!(await shouldDispatch(task))) {
          return { status: 409, body: { error: '该任务已有运行记录', taskKey: task.taskKey } }
        }
        return { status: 202, body: { queued: enqueue(task), taskKey: task.taskKey } }
      }
      const result = await discover()
      return { status: 202, body: result }
    }

    ctx.http.route('POST', '/runs', manualDispatch)
    ctx.http.route('POST', '/dispatch', manualDispatch)

    ctx.http.route('POST', '/cancel', async (request) => cancelRequest(request, { log: true }))

}
