import { ApiError } from '../services/witops-client.js'
import { detailExtras, detailType, fetchDetail } from '../services/detail.js'
import { ManualLinkError } from '../services/manual-link.js'
import { asPositiveInt, pick, text } from '../services/util.js'

export function registerRoutes(ctx, api) {
  const {
    refreshAccounts,
    clearReadCache,
    cached,
    remember,
    parseTypeList,
    normalizeProjectTasks,
    withPanelLink,
    normalizeItem,
    mine,
    requirement,
    previewMany,
    authStatus,
    respond,
    agentStatus,
    numericId,
    failure,
    config,
    session,
    client,
    dispatch,
    links,
    manualLink,
    agentApi,
    agentSkillSync,
    ApiError,
  } = api

  // 宿主调用：账号密码只在这一个路由里出现，换完 token 立即丢弃。
  ctx.http.route('POST', '/session/open', async (request) => {
    const body = request.json() ?? {}
    try {
      return respond(200, await session.login({ account: body.account, password: body.password }))
    } catch (error) {
      return failure(error)
    }
  })

  // 宿主自动登录：accounts-core 已提供账号密码时换一次 token；密码不离开插件。
  ctx.http.route('POST', '/session/auto', async () => {
    try {
      if (!api.getAccountCredential()) await refreshAccounts({ reason: 'auto-login' })
      const credential = api.getAccountCredential()
      if (!credential?.account || !credential.password) {
        return failure(
          ctx.error(1001, '统一账号未配置 WitOps 账号密码', { reason: 'missing-credentials' }),
        )
      }
      return respond(
        200,
        await session.login({ account: credential.account, password: credential.password }),
      )
    } catch (error) {
      return failure(error)
    }
  })

  // 面板内联详情：只读。列表字段复用 normalizeItem，这里只补描述/附件/预计工时。
  function linkFailure(error) {
    if (error instanceof ManualLinkError) {
      return respond(error.status, {
        error: error.message,
        code: error.code,
        detail: error.detail,
      })
    }
    return failure(error)
  }

  ctx.http.route('GET', '/trellis-tasks', async (request) => {
    try {
      return respond(
        200,
        await manualLink.listTasks({
          repositoryId: text(request.query.repositoryId),
          query: text(request.query.query),
          includeArchived:
            request.query.includeArchived === '1' || request.query.includeArchived === 'true',
          limit: request.query.limit,
        }),
      )
    } catch (error) {
      return linkFailure(error)
    }
  })

  ctx.http.route('POST', '/link', async (request) => {
    try {
      return respond(200, await manualLink.link(request.json() ?? {}))
    } catch (error) {
      return linkFailure(error)
    }
  })

  ctx.http.route('DELETE', '/link', async (request) => {
    try {
      return respond(200, await manualLink.unlink(request.json() ?? {}))
    } catch (error) {
      return linkFailure(error)
    }
  })

  ctx.http.route('GET', '/item-detail', async (request) => {
    const type = detailType(request.query.type)
    const id = text(request.query.id)
    if (type === null) return respond(400, { error: 'type 必须是 0/2/3/4 之一' })
    if (!id) return respond(400, { error: '缺少 id' })
    try {
      const found = await fetchDetail({ session, client, type, id })
      if (!found) return respond(404, { error: `平台任务不存在: ${id}` })
      // 需求详情页同时给出已拆分子任务，省掉面板的第二次请求。
      let children = []
      let childrenError = null
      if (type === 3) {
        try {
          const data = await session.authorized((token) =>
            client.childTask({ id: numericId(id), type: 3 }, { token }),
          )
          children = normalizeProjectTasks(data, { flatten: true }).map(withPanelLink)
        } catch (error) {
          if (error?.authExpired || error?.code === 1001) throw error
          childrenError = error.message
        }
      }
      const item = { ...normalizeItem({ ...found.detail, type }), ...detailExtras(found.detail) }
      return respond(200, {
        item,
        trellisTasks: await links.forItem(item).catch(() => []),
        children,
        childrenError,
        source: found.source,
        fetchedAt: new Date().toISOString(),
      })
    } catch (error) {
      return failure(error)
    }
  })

  ctx.http.route('GET', '/mine', async (request) => {
    try {
      const data = await mine({
        types: parseTypeList(request.query.types),
        filters: {
          code: request.query.code,
          name: request.query.name,
          priority: request.query.priority,
          status: request.query.status,
          categories: request.query.categories,
          iterationId: request.query.iterationId,
          allUsers: request.query.allUsers === '1',
        },
        force: request.query.refresh === '1',
      })
      return respond(200, data)
    } catch (error) {
      return failure(error)
    }
  })

  ctx.http.route('GET', '/filters', async (request) => {
    try {
      return respond(
        200,
        await dispatch.loadFilterOptions({ force: request.query.refresh === '1' }),
      )
    } catch (error) {
      return failure(error)
    }
  })

  ctx.http.route('GET', '/tasks', async (request) => {
    try {
      const data = await dispatch.tasksPage({
        page: request.query.page,
        size: request.query.size,
        status: request.query.status || config.status,
        type: request.query.type || config.type,
      })
      return respond(200, data)
    } catch (error) {
      return failure(error)
    }
  })

  ctx.http.route('POST', '/refresh', async () => {
    clearReadCache()
    links.invalidate()
    await dispatch.loadDictionaries({ force: true })
    return respond(200, { ok: true })
  })

  ctx.http.route('GET', '/auth', async () => respond(200, await authStatus()))

  // 供统一账号小组件使用：只暴露凭据来源与账号名，不暴露密码。
  ctx.http.route('GET', '/credentials', async () => {
    // 启动顺序可能让 accounts-core 晚于本插件就绪；读取时懒重试一次。
    if (api.getAccountsError() && config.credentialSource !== 'local') {
      await refreshAccounts({ reason: 'credentials-retry' })
    }
    return respond(200, {
      available: api.getAccountsAvailable(),
      source: api.getAccountCredential()
        ? 'accounts'
        : api.getAccountsAvailable()
          ? 'none'
          : 'local',
      systemId: config.accountSystemId,
      systemName: config.accountSystemName,
      accountId: api.getAccountCredential()?.accountId ?? '',
      username: text(config.credentials.account),
      hasPassword:
        Boolean(text(config.credentials.password)) || Boolean(await session.hasStoredPassword()),
      // 统一账号插件未运行时只是回退本地配置，不把内部 capability 错误抛给面板。
      error: api.getAccountsAvailable() && api.getAccountsError() ? api.getAccountsError() : '',
    })
  })

  ctx.http.route('GET', '/projects', async () => {
    try {
      const result = await ctx.capabilities.call('trellis.projects', 'list')
      const projects = await Promise.all(
        (result?.projects ?? []).map(async (project) => {
          const base = {
            repositoryId: project.repositoryId,
            name: project.name ?? project.repositoryId,
            path: project.path ?? null,
            branch: null,
            branches: [],
          }
          try {
            const info = await ctx.capabilities.call('trellis.projects', 'branches', {
              repositoryId: project.repositoryId,
            })
            return {
              ...base,
              branch: info?.branch ?? null,
              branches: Array.isArray(info?.branches) ? info.branches : [],
            }
          } catch (error) {
            ctx.log.warn('本地分支读取失败', {
              repositoryId: project.repositoryId,
              message: error.message,
            })
            return base
          }
        }),
      )
      return respond(200, {
        projects,
        defaultRepositoryId: text(config.repositoryId) || projects[0]?.repositoryId || null,
      })
    } catch (error) {
      return failure(error)
    }
  })

  ctx.http.route('GET', '/developers', async (request) => {
    try {
      return respond(
        200,
        await dispatch.listDevelopers({ repositoryId: request.query?.repositoryId }),
      )
    } catch (error) {
      return failure(error)
    }
  })

  ctx.http.route('PUT', '/developer-bindings', async (request) => {
    try {
      return respond(200, await dispatch.bindDeveloper(request.json() ?? {}))
    } catch (error) {
      return failure(error)
    }
  })

  ctx.http.route('POST', '/dispatch/preview', async (request) => {
    try {
      return respond(200, await previewMany(request.json() ?? {}))
    } catch (error) {
      return failure(error)
    }
  })

  ctx.http.route('POST', '/dispatch', async (request) => {
    try {
      const items = dispatch.normalizeItems(request.json() ?? {})
      const result = await dispatch.createBatch(items)
      return respond(200, result)
    } catch (error) {
      return failure(error)
    }
  })

  ctx.http.route('POST', '/sync', async (request) => {
    try {
      const body = request.json() ?? {}
      const result = await dispatch.syncRecent({
        size: asPositiveInt(body.size, config.maxPerSync),
        repositoryId: body.repositoryId,
        taskType: body.taskType,
        workType: body.workType,
      })
      return respond(200, result)
    } catch (error) {
      return failure(error)
    }
  })

  ctx.http.route('GET', '/imported', async (request) => {
    try {
      return respond(200, await dispatch.importedList({ limit: request.query.limit }))
    } catch (error) {
      return failure(error)
    }
  })

  ctx.http.route('GET', '/executions', async (request) => {
    const limit = Math.min(100, Number(request.query.limit) || 20)
    const runs = await ctx.runs.list({ limit })
    return respond(200, { runs })
  })

  ctx.http.route('GET', '/status', async () => {
    const auth = await authStatus()
    const imported = await links.listImported({ limit: 500 }).catch(() => [])
    return respond(200, {
      configured: Boolean(config.baseUrl),
      authMode: 'host',
      credentialSource: api.getAccountCredential() ? 'accounts' : 'local',
      accountsError: api.getAccountsError() || null,
      userId: auth.userId,
      cacheTtlMs: config.cacheTtlMs,
      repositoryId: config.repositoryId || null,
      auth,
      dispatch: {
        repositoryId: config.repositoryId || null,
        assignee: config.assignee || null,
        assignedToUserId: config.assignedToUserId,
        skipIfNoAssignee: config.skipIfNoAssignee !== false,
        keepRaw: Boolean(config.keepRaw),
        maxPerSync: config.maxPerSync,
        poll: config.poll,
        imported: imported.length,
      },
      agentSkills: agentSkillSync.status(),
    })
  })

  // 本机编码 Agent 的稳定 HTTP 契约。路由使用精确路径，动态参数走 query，
  // 这样插件 SDK 的 exact-route 匹配在桌面宿主和各 Agent CLI 上行为一致。
  ctx.http.route('GET', '/agent/status', agentStatus)
  ctx.http.route('GET', '/agent/requirement', agentApi.requirement)
  ctx.http.route('GET', '/agent/catalog/projects', agentApi.catalogProjects)
  ctx.http.route('GET', '/agent/catalog/modules', agentApi.catalogModules)
  ctx.http.route('GET', '/agent/catalog/users', agentApi.catalogUsers)
  ctx.http.route('GET', '/agent/catalog/dictionaries', agentApi.catalogDictionaries)
  ctx.http.route('GET', '/agent/flows', agentApi.catalogFlows)
  ctx.http.route('POST', '/agent/preview', agentApi.preview)
  ctx.http.route('POST', '/agent/create', agentApi.create)
  ctx.http.route('GET', '/agent/operation', agentApi.operation)
  ctx.http.route('POST', '/agent/link', agentApi.link)
}
