import { ApiError } from '../services/witops-client.js'
import { detailExtras, detailType, fetchDetail } from '../services/detail.js'
import { ManualLinkError } from '../services/manual-link.js'
import { buildTaskFilters, groupByRequirement, sanitizePreferences } from '../services/team-view.js'
import { asPositiveInt, numberOrNull, pick, text } from '../services/util.js'

export function registerRoutes(ctx, api) {
  const {
    refreshAccounts,
    clearReadCache,
    cached,
    remember,
    parseTypeList,
    rowsOf,
    normalizeProjectList,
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
    planSpaceQueries,
    fetchSpacePage,
    enrichRequirements,
    failure,
    config,
    session,
    client,
    dispatch,
    links,
    manualLink,
    agentApi,
    agentSkillSync,
    teamMode,
    ApiError,
  } = api

    if (teamMode) {
      // 宿主调用：账号密码只在这一个路由里出现，换完 token 立即丢弃。
      ctx.http.route('POST', '/session/open', async (request) => {
        const body = request.json() ?? {}
        try {
          return respond(
            200,
            await session.login({ account: body.account, password: body.password }),
          )
        } catch (error) {
          return failure(error)
        }
      })

      // 面板：我管理的 + 我参与的
      ctx.http.route('GET', '/project-space', async () => {
        try {
          const data = await session.authorized(async (token) => {
            const [managed, joined] = await Promise.all([
              client.projectByMaster({}, { token }).catch((error) => {
                if (error instanceof ApiError) throw error
                return null
              }),
              client.projectByParticipant({}, { token }),
            ])
            return {
              managed: normalizeProjectList(managed),
              joined: normalizeProjectList(joined),
            }
          })
          return respond(200, data)
        } catch (error) {
          return failure(error)
        }
      })

      // 面板：所选空间（可多选）下的任务列表。
      // 平台 POST /task/task/page 有两个坑，都用真实项目验证过：
      // 1. 产品空间（RD***）只认 productId/productIds，项目空间（PS***）只认 projectId/projectIds，
      //    传错键不报错，直接返回 0 条；所以先按 /project/list 分类，再分组查询合并。
      // 2. `types` 在 PageTaskReq 里是业务类型（0/1/5...），不是 需求3/任务4/缺陷2，
      //    传 3/4/2 会把结果筛成 0，因此这里不再下发（类型由面板按行展示）。
      // last:'true' 表示只看当前版本（与 witops-web 项目空间任务列表一致）。
      // 返回里同时给扁平 items 和按需求分组好的 groups：分组是纯函数，放服务端只为让面板少算一遍。
      ctx.http.route('GET', '/project-tasks', async (request) => {
        try {
          const ids = text(request.query.projectIds)
            .split(',')
            .map((part) => text(part))
            .filter(Boolean)
            .slice(0, 20)
          const single = text(request.query.projectId)
          if (!ids.length && !single) return respond(400, { error: '缺少 projectId' })
          const wanted = ids.length ? ids : [single]
          const page = Math.max(1, asPositiveInt(request.query.page, 1))
          const size = Math.min(200, Math.max(1, asPositiveInt(request.query.size, 50)))
          const filters = buildTaskFilters(request.query)
          // type: '0' 产品空间 / '2' 项目空间；不传则按空间清单自动判断。
          const plan = await planSpaceQueries(wanted, text(request.query.type))
          const items = []
          let total = 0
          await session.authorized(async (token) => {
            for (const step of plan) {
              const data = await fetchSpacePage(step.kind, step.ids, { page, size, filters }, token)
              total += Number(data?.total ?? 0)
              for (const row of normalizeProjectTasks(data, { flatten: true })) {
                items.push(withPanelLink(row))
              }
            }
          })
          const unique = []
          const seen = new Set()
          for (const item of items) {
            const key = `${item.type}:${item.id}`
            if (seen.has(key)) continue
            seen.add(key)
            unique.push(item)
          }
          const groups = groupByRequirement(unique)
          await enrichRequirements(groups, plan).catch(() => {})
          return respond(200, { page, size, total, items: unique, groups })
        } catch (error) {
          return failure(error)
        }
      })

      // 面板：某个需求（或任务/缺陷）下的直接子项。展开时按需调用，面板侧做缓存。
      ctx.http.route('GET', '/children', async (request) => {
        try {
          const id = text(request.query.id)
          const type = numberOrNull(request.query.type) ?? 4
          if (!id) return respond(400, { error: '缺少 id' })
          const key = `children:${type}:${id}`
          const hit = cached(key)
          if (hit) return respond(200, { items: hit, cached: true })
          const data = await session.authorized((token) =>
            client.childTask({ id: numericId(id), type }, { token }),
          )
          const items = normalizeProjectTasks(data, { flatten: true }).map(withPanelLink)
          remember(key, items)
          return respond(200, { items, cached: false })
        } catch (error) {
          return failure(error)
        }
      })

      // 负责人下拉：一次拉一份用户清单，面板展开多选时用。
      // 普通成员可能没有 sysUser 权限，失败时返回空列表让面板退回到“已出现的人”。
      ctx.http.route('GET', '/users', async () => {
        const hit = cached('users')
        if (hit) return respond(200, { items: hit })
        try {
          const data = await session.authorized((token) =>
            client.userPage({ current: 1, size: 2000, status: 1 }, { token }),
          )
          const items = rowsOf(data)
            .map((row) => ({
              id: text(pick(row, 'id', 'userId')),
              name: text(pick(row, 'username', 'nickname', 'name', 'displayName')),
            }))
            .filter((row) => row.id && row.name)
          remember('users', items)
          return respond(200, { items })
        } catch (error) {
          return respond(200, { items: [], error: error.message, degraded: true })
        }
      })

      // 迭代下拉：/iteration/list，按选中的项目过滤；失败同样降级为空。
      ctx.http.route('GET', '/iterations', async (request) => {
        const projectId = text(request.query.projectId)
        const key = `iterations:${projectId}`
        const hit = cached(key)
        if (hit) return respond(200, { items: hit })
        try {
          const body = {}
          if (projectId) body.projectId = numericId(projectId)
          const data = await session.authorized((token) => client.iterations(body, { token }))
          const items = rowsOf(data)
            .map((row) => ({
              id: text(pick(row, 'id', 'iterationId')),
              name: text(pick(row, 'name', 'iterationName', 'title')),
            }))
            .filter((row) => row.id && row.name)
          remember(key, items)
          return respond(200, { items })
        } catch (error) {
          return respond(200, { items: [], error: error.message, degraded: true })
        }
      })
    }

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

    // 面板偏好：team 下 ctx.store 已按用户分区（user:<id>:<key>），
    // 面板 iframe 是 sandbox 无 same-origin，localStorage 会抛 SecurityError，所以落服务端。
    const PREFS_KEY = 'panel:preferences'
    const prefsAvailable =
      typeof ctx.store?.get === 'function' && typeof ctx.store?.set === 'function'

    ctx.http.route('GET', '/prefs', async () => {
      if (!prefsAvailable) return respond(200, { prefs: {} })
      try {
        const prefs = (await ctx.store.get(PREFS_KEY)) ?? {}
        return respond(200, { prefs })
      } catch (error) {
        return respond(200, { prefs: {}, error: error.message })
      }
    })

    ctx.http.route('PUT', '/prefs', async (request) => {
      if (!prefsAvailable) return respond(200, { prefs: {} })
      const body = request.json() ?? {}
      try {
        const current = (await ctx.store.get(PREFS_KEY)) ?? {}
        const next = {
          ...current,
          ...sanitizePreferences(body),
          updatedAt: new Date().toISOString(),
        }
        await ctx.store.set(PREFS_KEY, next)
        return respond(200, { prefs: next })
      } catch (error) {
        return respond(200, { prefs: {}, error: error.message })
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
        source: api.getAccountCredential() ? 'accounts' : api.getAccountsAvailable() ? 'none' : 'local',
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

    // 面板会话入口：team.js 用 /session 读写登录态。
    ctx.http.route('GET', '/session', async () => {
      const current = await authStatus()
      return respond(200, {
        online: current.status === 'authenticated',
        account: current.account ?? null,
        source: current.source,
        credentialSource: current.credentialSource,
      })
    })

    ctx.http.route('POST', '/session', async (request) => {
      const body = request.json() ?? {}
      if (!text(body.account) || !text(body.password)) {
        return respond(400, { error: '需要 account 与 password' })
      }
      try {
        await session.login({
          account: body.account,
          password: body.password,
          remember: body.remember === true,
          source: 'panel',
        })
        clearReadCache()
        return respond(200, { ok: true, auth: await authStatus() })
      } catch (error) {
        return failure(error, 502)
      }
    })

    ctx.http.route('DELETE', '/session', async () => {
      await session.logout()
      return respond(200, { ok: true })
    })

    ctx.http.route('POST', '/login', async (request) => {
      const body = request.json() ?? {}
      if (!text(body.account) || !text(body.password)) {
        return respond(400, { error: '需要 account 与 password' })
      }
      try {
        await session.login({
          account: body.account,
          password: body.password,
          remember: body.remember === true,
          source: 'panel',
        })
        clearReadCache()
        return respond(200, { ok: true, auth: await authStatus() })
      } catch (error) {
        return failure(error, 502)
      }
    })

    ctx.http.route('POST', '/logout', async () => {
      await session.logout()
      return respond(200, { ok: true, auth: await authStatus() })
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
        authMode: session.mode,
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
