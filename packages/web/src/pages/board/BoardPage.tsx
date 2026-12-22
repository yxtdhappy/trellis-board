import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  fetchTaskSpaceAssignees,
  logout,
  type TaskSpace,
  type TaskSpaceAssignee,
} from '@/api/board'
import { ProjectRail, type LocalAssociation } from '@/components/layout/ProjectRail'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { TopBar, type BoardNavItem } from '@/components/layout/TopBar'
import { isBranchAssociationPaused } from '@/lib/project-rail-association.js'
import { useBoard } from '@/hooks/useBoard'
import { AttentionQueue } from '@/features/board/AttentionQueue'
import { ArchiveView } from '@/features/board/ArchiveView'
import { ExecutionHeader } from '@/features/board/ExecutionHeader'
import { FlowSignals } from '@/features/board/FlowSignals'
import { Kanban } from '@/features/board/Kanban'
import { useLocalTaskState } from '@/features/board/useLocalTaskState'
import type { TaskLocalState } from '@/features/board/TaskCard'
import { toast } from 'sonner'
import { errorMessage, listen } from '@/desktop/tauri'
import { UpdateDialog } from '@/desktop/UpdateDialog'
import { useClientUpdate } from '@/hooks/useClientUpdate'
import { useServerVersion } from '@/hooks/useServerVersion'
import { Overview } from '@/features/board/Overview'
import { OwnershipInboxPanel } from '@/features/board/OwnershipInboxPanel'
import { PluginPanel } from '@/features/plugins/PluginPanel'
import { TeamView } from '@/features/board/TeamView'
import { filterGroups } from '@/features/board/selectors'
import { AssignmentsDialog } from '@/features/board/dialogs/AssignmentsDialog'
import { CreateTaskDialog } from '@/features/board/dialogs/CreateTaskDialog'
import { PasswordDialog } from '@/features/board/dialogs/PasswordDialog'
import { ProjectManagerDialog } from '@/features/board/dialogs/ProjectManagerDialog'
import { PublishOperationDialog } from '@/features/board/dialogs/PublishOperationDialog'
import { SavedViewsDialog } from '@/features/board/dialogs/SavedViewsDialog'
import { TaskDetailDialog } from '@/features/board/dialogs/TaskDetailDialog'
import { useShareLinkOpen } from '@/features/board/useShareLinkOpen'
import { taskIdFromExecutionKey } from '@/lib/share-link.ts'
import { TaskOperationList } from '@/features/board/TaskOperationList'
import { HandoffNotice } from '@/desktop/HandoffNotice'
import { LiveSyncControlDialog } from '@/desktop/LiveSyncControlDialog'
import { SyncNotice } from '@/desktop/SyncNotice'
import { isAttention, type BoardTask } from '@/features/board/task-view'
import { FILTER_STAGES } from '@/lib/execution-filter.js'
import { fetchPanels, type PluginPanel as PluginPanelInfo } from '@/api/panels'
import { fetchDesktopPanels } from '@/api/desktop-plugins'
import { resolveRuntimeRole } from '@/lib/role'
import { readAppNameFromMeta, resolveAppName } from '@/lib/app-name.js'
import { withBasePath } from '@/lib/base-path.js'
import { DesktopPluginsView } from '@/features/plugins/DesktopPluginsView'
import { canManageProject, createIdempotencyKey, taskVersion } from '@/lib/team-client.js'
import { normalizeOwnershipBranches } from '@/lib/ownership-inbox.js'
import type { OwnershipBranchOption, OwnershipLocalAssociation } from '@/lib/ownership-inbox.js'
import { taskInstanceKey } from '@/lib/task-view-key.js'
import { isWorkType, type WorkType } from '@trellis-board/shared/work-types.js'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { invoke as transportInvoke } from '@/desktop/tauri'
import { normalizeBranchInspection } from '@/lib/branch-rebind.js'

function normalizeViews(value: unknown): { id: string; name: string }[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const record = item as Record<string, unknown>
    if (typeof record.id !== 'string' || typeof record.name !== 'string') return []
    return [{ id: record.id, name: record.name }]
  })
}

const NAV: BoardNavItem[] = [
  { id: 'pipeline', label: '任务流水线' },
  { id: 'team', label: '团队视角' },
  { id: 'archive', label: '归档索引' },
]

// 仅桌面客户端可见：管理 EXE 内置的插件宿主。
const DESKTOP_PLUGIN_NAV: BoardNavItem = { id: 'desktop-plugins', label: '插件' }

type DesktopClientIdentity = { name?: string; version?: string }

export function BoardPage() {
  const confirm = useConfirm()
  const controller = useBoard()
  const [view, setView] = useState('pipeline')
  const [panels, setPanels] = useState<PluginPanelInfo[]>([])
  const [selected, setSelected] = useState<BoardTask | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [assignmentsOpen, setAssignmentsOpen] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [passwordChanged, setPasswordChanged] = useState(false)
  const [projectsOpen, setProjectsOpen] = useState(false)
  const [viewsOpen, setViewsOpen] = useState(false)
  const [taskAssignees, setTaskAssignees] = useState<TaskSpaceAssignee[]>([])
  const [localAssociations, setLocalAssociations] = useState<LocalAssociation[]>([])
  const [clientBrandName, setClientBrandName] = useState('')
  const [clientVersion, setClientVersion] = useState('')
  const [updateOpen, setUpdateOpen] = useState(false)
  const [railOpen, setRailOpen] = useState(false)
  const serverVersion = useServerVersion()

  const {
    board,
    tasks,
    projects,
    filters,
    setFilters,
    actions,
    runtime,
    teamPage,
    ownershipInbox,
    loading,
    error,
  } = controller

  const metaAppName = useMemo(() => readAppNameFromMeta(), [])
  const brandName = useMemo(
    () =>
      resolveAppName({
        runtimeAppName: runtime?.appName,
        metaAppName,
        clientAppName: clientBrandName,
      }),
    [runtime?.appName, metaAppName, clientBrandName],
  )

  // 本地能力由 `@/desktop/tauri` 统一解析：桌面 EXE 走 IPC，
  // 浏览器客户端页面走本机 headless agent 的 HTTP 桥，两者都算「桌面能力可用」。
  const desktopInvoke = transportInvoke
  const isTauri = Boolean(desktopInvoke)
  const clientUpdate = useClientUpdate(isTauri)
  const role = resolveRuntimeRole({
    injected: (window as Window & { __TRELLIS_ROLE__?: string }).__TRELLIS_ROLE__,
    build: import.meta.env.VITE_TRELLIS_ROLE,
  })
  const isClient = role === 'client'
  const defaultCreateWorkType = useMemo<WorkType | ''>(() => {
    if (typeof window === 'undefined') return ''
    const value = new URLSearchParams(window.location.search).get('workType')
    return isWorkType(value) ? value : ''
  }, [])
  const ownershipTaskSpaces = useMemo(() => {
    const byProject = new Map<string, OwnershipBranchOption[]>()
    for (const project of projects) {
      byProject.set(project.id, normalizeOwnershipBranches(project.taskSpaces))
    }
    return byProject
  }, [projects])
  const ownershipLocalAssociations = useMemo(() => {
    const byTaskSpace = new Map<string, OwnershipLocalAssociation>()
    for (const association of localAssociations) {
      byTaskSpace.set(association.taskSpaceId, {
        status: association.status,
        readOnly: association.readOnly,
        detachPending: association.detachPending,
        lastErrorCode: association.lastErrorCode,
      })
    }
    return byTaskSpace
  }, [localAssociations])
  const localTaskSpaceIds = useMemo(
    () => [...new Set(tasks.flatMap((task) => (task.taskSpaceId ? [task.taskSpaceId] : [])))],
    [tasks],
  )
  const {
    readonlyDirs,
    localDirs,
    refresh: refreshLocalTaskState,
  } = useLocalTaskState(localTaskSpaceIds)
  const localStateFor = useCallback(
    (task: BoardTask): TaskLocalState | undefined => {
      if (!isTauri || !task.taskSpaceId) return undefined
      const key = `${task.taskSpaceId}\u0000${task.relativeDir}`
      if (readonlyDirs.has(key)) return 'readonly'
      if (localDirs.has(key)) return 'local'
      return task.executionTaskKey ? 'remote' : undefined
    },
    [isTauri, readonlyDirs, localDirs],
  )
  const downloadTask = useCallback(
    async (task: BoardTask) => {
      const taskSpaceId = task.taskSpaceId
      const taskId = taskIdFromExecutionKey(task.executionTaskKey)
      if (!desktopInvoke || !taskSpaceId || !taskId) return
      try {
        await desktopInvoke('live_task_download', { taskSpaceId, taskId })
        toast.success('已下载到本机')
        void refreshLocalTaskState()
      } catch (error) {
        toast.error(errorMessage(error, '下载任务失败'))
      }
    },
    [desktopInvoke, refreshLocalTaskState],
  )
  const canManageAdmin =
    Boolean(runtime?.systemAdmin) ||
    Boolean(runtime?.teams?.some((team) => team.role === 'admin')) ||
    projects.some((project) => canManageProject(project))
  const adminHref = !isTauri && canManageAdmin ? withBasePath('/admin.html') : undefined

  const groups = useMemo(
    () => filterGroups(tasks, filters, projects, board?.savedViews || [], { scopedByServer: true }),
    [tasks, filters, projects, board?.savedViews],
  )
  const taskSpacesById = useMemo<Map<string, TaskSpace>>(
    () =>
      new Map(
        projects.flatMap((project) =>
          (project.taskSpaces || []).map((taskSpace) => [taskSpace.id, taskSpace] as const),
        ),
      ),
    [projects],
  )
  const mustChangePassword = Boolean(runtime?.user?.mustChangePassword) && !passwordChanged
  useShareLinkOpen({
    tasks,
    onOpen: setSelected,
    enabled: Boolean(runtime) && !mustChangePassword,
  })

  const selectedTaskSpace = selected?.taskSpaceId
    ? taskSpacesById.get(selected.taskSpaceId) || null
    : null
  const assignees = useMemo(
    () => [
      ...new Set(
        tasks.map((task) => task.assignee).filter((name): name is string => Boolean(name)),
      ),
    ],
    [tasks],
  )
  const detailAssignees = taskAssignees.length
    ? taskAssignees.map((member) => member.trellisDevId)
    : assignees
  const displayName = runtime?.user?.displayName || runtime?.user?.username || '看板用户'
  const savedViews = useMemo(() => normalizeViews(board?.savedViews), [board?.savedViews])
  const archived = useMemo(() => tasks.filter((task) => task.archived), [tasks])
  const archiveRevisionValue =
    controller.teamStatus?.archiveRevision ?? controller.teamStatus?.queryRevision
  const archiveRevision =
    typeof archiveRevisionValue === 'number' || typeof archiveRevisionValue === 'string'
      ? archiveRevisionValue
      : null
  const activeCount = tasks.filter((task) => !task.archived).length
  // 服务端未下发 features 时按开启处理；只有明确 false 才视为插件被屏蔽。
  // 服务端插件面板只给非客户端页面；客户端插件由插件宿主提供。
  const serverPluginsEnabled = !isClient && runtime?.features?.pluginsEnabled !== false
  const loadPanels = useCallback(async () => {
    const [remote, desktop] = await Promise.all([
      serverPluginsEnabled ? fetchPanels().catch(() => []) : Promise.resolve([]),
      isClient ? fetchDesktopPanels().catch(() => []) : Promise.resolve([]),
    ])
    setPanels([...remote, ...desktop])
  }, [isClient, serverPluginsEnabled])
  const navItems = useMemo<BoardNavItem[]>(
    () => [
      ...NAV,
      ...(isClient ? [DESKTOP_PLUGIN_NAV] : []),
      ...panels
        .filter((panel) => panel.placement === 'view')
        .map((panel) => ({ id: `panel:${panel.pluginId}:${panel.id}`, label: panel.title })),
    ],
    [isClient, panels],
  )
  const activePanel = panels.find((panel) => `panel:${panel.pluginId}:${panel.id}` === view)
  const createProject =
    filters.projectId === 'all'
      ? projects[0]
      : projects.find((project) => project.id === filters.projectId)
  const createProjectId = createProject?.id || ''
  const localTaskSpaceId =
    createProject?.taskSpaces?.find((taskSpace) =>
      localAssociations.some(
        (association) =>
          association.projectId === createProjectId &&
          association.taskSpaceId === taskSpace.id &&
          association.status === 'approved' &&
          !association.readOnly &&
          association.liveSyncStatus !== 'error' &&
          !isBranchAssociationPaused(association),
      ),
    )?.id || ''
  const resolveCreateTaskCurrentBranch = useCallback(
    async (projectId: string, preferredTaskSpaceId: string) => {
      const invoke = desktopInvoke
      if (!invoke) return null
      const associations = localAssociations.filter(
        (association) =>
          association.projectId === projectId &&
          association.status === 'approved' &&
          !association.detachPending,
      )
      if (associations.length === 0) return null
      const preferred = associations.find(
        (association) => association.taskSpaceId === preferredTaskSpaceId,
      )
      const candidates = preferred ? [preferred] : associations
      const branches = new Set<string>()
      await Promise.all(
        candidates.map(async (association) => {
          try {
            const value = await invoke('inspect_associated_project_branches', {
              taskSpaceId: association.taskSpaceId,
            })
            const currentBranch = normalizeBranchInspection(value).currentBranch
            if (currentBranch) branches.add(currentBranch)
          } catch {
            /* 单个关联探测失败时继续尝试同项目其他关联 */
          }
        }),
      )
      const [branch] = branches
      return branches.size === 1 && branch ? branch : null
    },
    [desktopInvoke, localAssociations],
  )

  useEffect(() => {
    setSelected(null)
  }, [filters.teamId])

  useEffect(() => {
    if (!selected) return
    const fresh = tasks.find((task) => taskInstanceKey(task) === taskInstanceKey(selected))
    if (fresh && fresh !== selected) setSelected(fresh)
  }, [tasks, selected])

  useEffect(() => {
    if (!selected?.taskSpaceId) {
      setTaskAssignees([])
      return
    }
    let active = true
    fetchTaskSpaceAssignees(selected.taskSpaceId)
      .then((values) => {
        if (active) setTaskAssignees(values)
      })
      .catch(() => {
        if (active) setTaskAssignees([])
      })
    return () => {
      active = false
    }
  }, [selected?.taskSpaceId])

  useEffect(() => {
    if (runtime?.user?.mustChangePassword) setPasswordOpen(true)
  }, [runtime?.user?.mustChangePassword])

  useEffect(() => {
    document.title = brandName || '看板'
  }, [brandName])

  useEffect(() => {
    if (!desktopInvoke) return
    let active = true
    desktopInvoke('client_identity')
      .then((value) => {
        if (!active || !value || typeof value !== 'object') return
        const identity = value as DesktopClientIdentity
        if (typeof identity.name === 'string' && identity.name.trim()) {
          setClientBrandName(identity.name.trim())
        }
        if (typeof identity.version === 'string' && identity.version.trim()) {
          setClientVersion(identity.version.trim())
        }
      })
      .catch(() => {
        /* 旧客户端没有身份命令时继续使用默认品牌 */
      })
    return () => {
      active = false
    }
  }, [desktopInvoke])

  useEffect(() => {
    if (!listen) return
    let active = true
    let stop: (() => void) | undefined
    void listen('update-open-dialog', () => setUpdateOpen(true)).then((unlisten) => {
      if (active) stop = unlisten
      else unlisten()
    })
    return () => {
      active = false
      stop?.()
    }
  }, [])

  useEffect(() => {
    if (view !== 'plugins') return
    setView('pipeline')
  }, [view])

  useEffect(() => {
    if (!runtime) return
    void loadPanels()
  }, [runtime, loadPanels])

  useEffect(() => {
    if (view !== 'plugins' || !serverPluginsEnabled) return
    void loadPanels()
  }, [view, serverPluginsEnabled, loadPanels])

  // 插件页改排序后立即重排导航，不用切走再回来。
  useEffect(() => {
    const refresh = () => void loadPanels()
    window.addEventListener('trellis:panels-changed', refresh)
    return () => window.removeEventListener('trellis:panels-changed', refresh)
  }, [loadPanels])

  const syncLabel = `${projects.length} 个授权项目 · 事件驱动 · 10 秒可见兜底`

  async function handleLogout() {
    if (desktopInvoke) {
      try {
        await desktopInvoke('desktop_logout')
        return
      } catch {
        /* 旧客户端没有桌面退出命令时回退到网页退出流程 */
      }
    }
    try {
      await logout()
    } finally {
      window.location.assign(withBasePath('/login.html'))
    }
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <TopBar
        brandName={brandName}
        version={clientVersion || undefined}
        serverVersion={serverVersion || undefined}
        updateAvailable={clientUpdate.available}
        latestVersion={clientUpdate.latestVersion || undefined}
        onOpenUpdate={isTauri ? () => setUpdateOpen(true) : undefined}
        onOpenRail={() => setRailOpen(true)}
        nav={navItems}
        activeNav={view}
        onNavigate={(id) => setView(id)}
        search={filters.search}
        onSearch={(value) => setFilters({ search: value })}
        onCreate={() => setCreateOpen(true)}
        displayName={displayName}
        teams={runtime?.teams || []}
        teamId={filters.teamId}
        onTeamChange={(teamId) => setFilters({ teamId })}
        onOpenAssignments={() => setAssignmentsOpen(true)}
        onOpenPassword={() => setPasswordOpen(true)}
        onLogout={handleLogout}
        adminHref={adminHref}
      />

      <div className="flex min-h-0 flex-1">
        <ProjectRail
          projects={projects}
          teams={runtime?.teams || []}
          defaultDeveloperId={runtime?.user?.username || ''}
          current={filters.projectId}
          teamId={filters.teamId}
          onSelect={(id) => {
            setFilters({ projectId: id, taskSpaceId: 'all' })
            setRailOpen(false)
          }}
          currentTaskSpace={filters.taskSpaceId}
          onSelectTaskSpace={(taskSpaceId) => {
            setFilters({ taskSpaceId })
            setRailOpen(false)
          }}
          ownershipInboxOpen={ownershipInbox.open}
          onSelectOwnershipInbox={(projectId) => {
            ownershipInbox.toggle(projectId)
            setRailOpen(false)
          }}
          onManage={() => setProjectsOpen(true)}
          manageEnabled={false}
          syncLabel={syncLabel}
          syncLive={!controller.status?.refreshRunning}
          refreshing={Boolean(controller.status?.refreshRunning) || loading}
          onRefresh={() => void actions.refresh()}
          onAssociationsChange={setLocalAssociations}
          mobileOpen={railOpen}
          onMobileOpenChange={setRailOpen}
        />

        <main className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          {view === 'pipeline' ? (
            <TaskOperationList
              operations={controller.operations}
              userKey={runtime?.user?.username || ''}
              taskSpaceId={filters.taskSpaceId === 'all' ? '' : filters.taskSpaceId}
              onRetry={actions.retryOperation}
              onCancel={actions.cancelOperation}
            />
          ) : null}

          {view === 'pipeline' ? (
            <>
              <ExecutionHeader
                filters={filters}
                onChange={setFilters}
                projects={projects}
                stages={FILTER_STAGES}
                assignees={assignees}
                total={activeCount}
                savedViews={savedViews}
                onSaveView={() => setViewsOpen(true)}
                onDeleteView={(id) => {
                  const view = savedViews.find((item) => item.id === id)
                  if (!view) return
                  void confirm({
                    title: `删除组合视图“${view.name}”？`,
                    description: '内置视图不会被修改。',
                    confirmText: '删除',
                    tone: 'danger',
                  }).then((confirmed) => {
                    if (confirmed) void actions.deleteView(id)
                  })
                }}
              />
              <OwnershipInboxPanel
                count={ownershipInbox.count}
                projectGroups={ownershipInbox.projectGroups}
                projectId={filters.projectId}
                open={ownershipInbox.open}
                items={ownershipInbox.items}
                total={ownershipInbox.total}
                nextCursor={ownershipInbox.nextCursor}
                loading={ownershipInbox.loading}
                loadingMore={ownershipInbox.loadingMore}
                error={ownershipInbox.error}
                currentUserId={runtime?.user?.id || ''}
                isTauri={isTauri}
                invoke={desktopInvoke || null}
                taskSpacesByProject={ownershipTaskSpaces}
                localAssociations={ownershipLocalAssociations}
                onToggle={() => ownershipInbox.toggle(filters.projectId)}
                onRetry={() => void ownershipInbox.reload()}
                onLoadMore={() => void ownershipInbox.loadMore()}
                onAssigned={() => {
                  toast.success('任务归属已更新')
                  void ownershipInbox.reload()
                  void actions.refresh()
                }}
              />
              <FlowSignals
                tasks={tasks.filter((task) => !task.archived)}
                wipLimit={board?.settings?.executionWipLimit}
                onSaveWip={actions.saveWip}
              />
              <AttentionQueue
                tasks={tasks.filter((task) => !task.archived)}
                onOpen={(task) => setSelected(task)}
              />
              <Overview
                active={activeCount}
                archived={archived.length}
                attention={tasks.filter((task) => !task.archived && isAttention(task)).length}
                repositories={projects.length}
              />
              <Kanban
                groups={groups}
                onOpen={(task) => setSelected(task)}
                onEditPlan={(task) => setSelected(task)}
                localStateFor={localStateFor}
                onDownload={(task) => void downloadTask(task)}
              />
            </>
          ) : null}

          {view === 'team' ? (
            <TeamView
              tasks={tasks.filter((task) => !task.archived)}
              projects={projects}
              stages={FILTER_STAGES}
              filters={filters}
              onChange={setFilters}
              onRefresh={() => void actions.refresh()}
              onOpen={(task) => setSelected(task)}
              loading={loading}
              summary={
                teamPage
                  ? `跨项目混合排序 · 当前页 ${teamPage.tasks.length} 条 · 服务端筛选后共 ${teamPage.total} 条`
                  : '按负责人统计'
              }
            />
          ) : null}

          {view === 'desktop-plugins' && isClient ? <DesktopPluginsView /> : null}

          {activePanel ? (
            <PluginPanel
              panel={activePanel}
              projectId={filters.projectId}
              projectName={projects.find((project) => project.id === filters.projectId)?.name || ''}
            />
          ) : null}

          {view === 'archive' ? (
            <ArchiveView
              projects={runtime?.projects || projects}
              teams={runtime?.teams || []}
              projectId={filters.projectId || 'all'}
              onProjectChange={(projectId) => setFilters({ projectId, taskSpaceId: 'all' })}
              branch={filters.branch}
              onBranchChange={(branch) => setFilters({ branch })}
              queryRevision={archiveRevision}
              onOpen={(task) => setSelected(task)}
            />
          ) : null}
        </main>
      </div>

      <CreateTaskDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        projects={projects}
        defaultProjectId={filters.projectId}
        defaultTaskSpaceId={filters.taskSpaceId === 'all' ? '' : filters.taskSpaceId}
        localTaskSpaceId={localTaskSpaceId}
        defaultWorkType={defaultCreateWorkType}
        resolveCurrentBranch={resolveCreateTaskCurrentBranch}
        onCreate={actions.createTask}
      />
      <AssignmentsDialog
        open={assignmentsOpen}
        onOpenChange={setAssignmentsOpen}
        assignments={controller.assignments}
        onAccept={actions.accept}
      />
      <PasswordDialog
        open={passwordOpen}
        onOpenChange={setPasswordOpen}
        onChanged={() => {
          setPasswordChanged(true)
          void actions.refresh()
        }}
      />
      <ProjectManagerDialog
        open={projectsOpen}
        onOpenChange={setProjectsOpen}
        projects={projects}
        onList={actions.repositories.list}
        onPick={actions.repositories.pick}
        onAdd={actions.repositories.add}
        onRemove={actions.repositories.remove}
        onScan={actions.refresh}
      />
      <PublishOperationDialog
        operation={controller.operation}
        onClose={actions.dismissOperation}
        onRetry={() => void actions.retryOperation()}
      />
      <SavedViewsDialog
        open={viewsOpen}
        onOpenChange={setViewsOpen}
        onSave={async (name, value) => {
          const id = await actions.saveView(name, value)
          if (id) setFilters({ executionView: id })
          return id
        }}
      />
      {isTauri ? (
        <UpdateDialog
          open={updateOpen}
          onOpenChange={setUpdateOpen}
          serverVersion={serverVersion}
        />
      ) : null}
      <HandoffNotice />
      <SyncNotice />
      <LiveSyncControlDialog />
      <TaskDetailDialog
        task={selected}
        open={Boolean(selected)}
        onOpenChange={(open) => !open && setSelected(null)}
        assignees={detailAssignees}
        taskSpace={selectedTaskSpace}
        onAssign={async (task, assignee) => {
          const version = taskVersion(task)
          if (!version) throw new Error('服务端未返回 taskVersion，请刷新项目后重试')
          const target = taskAssignees.find((member) => member.trellisDevId === assignee)
          if (!target) throw new Error('目标负责人没有可写项目身份，请刷新后重试')
          await actions.assign({
            taskSpaceId: task.taskSpaceId,
            // 带上 projectId，服务端会在填了的时候校验空间归属。
            projectId: task.projectId,
            executionTaskKey: task.executionTaskKey,
            assigneeUserId: target.userId,
            expectedTaskVersion: version,
            idempotencyKey: createIdempotencyKey(),
          })
        }}
        onPlanSaved={() => void actions.refresh()}
        tasks={tasks}
        actions={actions}
      />
    </div>
  )
}
