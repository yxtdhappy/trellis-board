import { ApiError, requestJson, redirectToLogin } from './request.ts'
import type { ArchiveFileMetadata, BoardTask } from '@/features/board/task-view'
import { withBasePath } from '@/lib/base-path.js'
import { normalizeTaskPage, taskContentMaterialized } from '@/lib/team-client.js'
import { buildOwnershipInboxQuery, normalizeOwnershipInboxPage } from '@/lib/ownership-inbox.js'

export type Project = {
  id: string
  taskSpaces?: TaskSpace[]
  teamId?: string
  teamName?: string
  name: string
  baselineBranch?: string | null
  path: string
  remoteIdentityHash?: string | null
  trellisDevId?: string | null
  members?: string[]
  workspaceMembers?: string[]
  developer?: string | null
  syncStatus?: string
  syncBranch?: string | null
  role?: string | null
  scanStatus?: string
  lastScanAt?: string | null
  activeTaskCount?: number | null
  taskCount?: number
  ownershipInboxCount?: number
  [key: string]: unknown
}

export type TaskSpaceListenerState =
  | 'online'
  | 'inactive'
  | 'unassociated'
  | 'unknown_legacy'
  | 'disabled'

export type TaskSpace = {
  id: string
  projectId: string
  branchName: string
  isBaseline?: boolean
  status: string
  revision: number
  indexedRevision: number
  boardActiveTaskCount?: number | null
  role?: string | null
  readOnly?: boolean
  canManage?: boolean
  lastError?: string | null
  approvedBindingCount?: number
  onlineListenerCount?: number
  listenerReportedBindingCount?: number
  lastListenerAt?: string | null
  listenerState?: TaskSpaceListenerState
}

export type TaskSpaceListener = {
  bindingId: string
  userId: string
  username: string
  displayName: string
  deviceName: string
  bindingStatus: string
  online: boolean
  listenerReportedAt: string | null
  lastListenerAt: string | null
  boundAt: string | null
  trellisDevId?: string | null
}

export type TaskSpaceListenerDetails = {
  taskSpaceId: string
  branchName: string
  listenerState: TaskSpaceListenerState
  approvedBindingCount: number
  onlineListenerCount: number
  lastListenerAt: string | null
  listeners: TaskSpaceListener[]
}

export type BoardPayload = {
  projects: Project[]
  tasks: BoardTask[]
  generatedAt?: string
  source?: string
  refreshRunning?: boolean
  refreshQueued?: boolean
  savedViews?: unknown[]
  watcher?: { enabled?: boolean; lastEvent?: { relativePath?: string } }
  settings?: { executionWipLimit?: number }
  [key: string]: unknown
}

export type BoardStatus = {
  refreshRunning?: boolean
  refreshQueued?: boolean
  lastRefreshAt?: string
  [key: string]: unknown
}

export type TeamRuntime = {
  team?: boolean
  mode?: string
  appName?: string | null
  authenticated: boolean
  user: {
    id?: string
    displayName?: string
    username?: string
    role?: string
    developerId?: string
    mustChangePassword?: boolean
  } | null
  systemAdmin?: boolean
  teams?: RuntimeTeam[]
  projects?: Project[]
  features?: {
    pluginsEnabled?: boolean
  }
}

export type RuntimeTeam = {
  id: string
  name: string
  role?: string | null
  status?: string
}

async function apiRequest(
  url: string,
  method = 'GET',
  body?: unknown,
  options: { headers?: Record<string, string> } = {},
) {
  try {
    return await requestJson(url, { method, body, headers: options.headers })
  } catch (error) {
    if (error instanceof ApiError && error.status === 401 && error.code !== 'AUTH_FAILED') {
      redirectToLogin()
    }
    throw error
  }
}

export async function api<T = unknown>(url: string, method = 'GET', body?: unknown) {
  const result = await apiRequest(url, method, body)
  return (result.status === 304 ? null : result.data) as T | null
}

export const getRuntime = () => api<TeamRuntime>('/api/runtime')

export const fetchBoard = (taskSpaceId?: string) =>
  api<BoardPayload>(
    taskSpaceId ? `/api/board?taskSpaceId=${encodeURIComponent(taskSpaceId)}` : '/api/board',
  )

export const saveWipLimit = (executionWipLimit: number, teamId?: string) =>
  api('/api/board/settings', 'PUT', {
    executionWipLimit,
    ...(teamId ? { teamId } : {}),
  })

export const fetchBoardSettings = (teamId: string) =>
  api<{ teamId?: string | null; executionWipLimit?: number }>(
    `/api/board/settings?teamId=${encodeURIComponent(teamId)}`,
  )

export const fetchSavedViews = (teamId: string) =>
  api<{ views?: unknown[] }>(`/api/saved-views?teamId=${encodeURIComponent(teamId)}`).then(
    (payload) => payload?.views || [],
  )

export const fetchTaskDetail = (task: BoardTask) => {
  if (!taskContentMaterialized(task)) return Promise.resolve(task)
  return api<{ task?: BoardTask }>('/api/task', 'POST', {
    taskSpaceId: task.taskSpaceId,
    projectId: task.projectId,
    taskPath: task.relativeDir,
  }).then((payload) => payload?.task || (payload as BoardTask | null))
}

export async function downloadArchiveFile(file: ArchiveFileMetadata) {
  let response: Response
  try {
    response = await fetch(withBasePath(file.downloadUrl), {
      credentials: 'same-origin',
      cache: 'no-store',
    })
  } catch {
    throw new ApiError('无法读取归档本地文件')
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    if (response.status === 401) redirectToLogin()
    throw new ApiError(payload?.error || '归档本地文件不可用', {
      status: response.status,
      code: payload?.code || null,
      details: payload?.details || null,
      recoverable: Boolean(payload?.recoverable),
      payload,
    })
  }
  const objectUrl = URL.createObjectURL(await response.blob())
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = file.name
  document.body.appendChild(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(objectUrl), 0)
  }
}

export type TeamQueryPage = {
  tasks: BoardTask[]
  assignees: string[]
  total: number
  nextCursor?: string | null
  queryRevision?: string
  queryDay?: string
}

export async function queryTeamTasks(query: string, etag: string | null) {
  const result = await apiRequest(`/api/tasks/query?${query}`, 'GET', undefined, {
    headers: etag ? { 'if-none-match': etag } : {},
  })
  if (result.status === 304) return { notModified: true as const, page: null, etag: result.etag }
  return {
    notModified: false as const,
    page: normalizeTaskPage(result.data) as TeamQueryPage,
    etag: result.etag,
  }
}

export async function fetchTeamStatus(etag: string | null) {
  const result = await apiRequest('/api/team/status', 'GET', undefined, {
    headers: etag ? { 'if-none-match': etag } : {},
  })
  if (result.status === 304) {
    return {
      notModified: true as const,
      status: null,
      etag: result.etag,
    }
  }
  return {
    notModified: false as const,
    status: result.data as Record<string, unknown>,
    etag: result.etag,
  }
}

export async function fetchOwnershipInbox({
  teamId,
  projectId,
  limit = 50,
  cursor = null,
}: {
  teamId: string
  projectId: string
  limit?: number
  cursor?: string | null
}) {
  const query = buildOwnershipInboxQuery({ teamId, projectId, limit, cursor })
  const result = await apiRequest(`/api/ownership-inbox?${query}`)
  return normalizeOwnershipInboxPage(result.data)
}

export const fetchAssignments = () =>
  api<{ assignments?: unknown[] }>('/api/assignments?state=pending')

export const acceptTask = (payload: unknown) => api('/api/tasks/accept', 'POST', payload)

export const fetchRepositories = () =>
  api<{ repositories: Project[] }>('/api/repositories').then((data) => data?.repositories || [])

export const pickFolders = () =>
  api<{ paths: string[] }>('/api/repositories/pick-folders', 'POST').then(
    (data) => data?.paths || [],
  )

export const addRepositories = (paths: string[]) =>
  api<BoardPayload>('/api/repositories', 'POST', { repositories: paths.map((path) => ({ path })) })

export const removeRepository = (id: string) => api('/api/repositories', 'DELETE', { id })

export const createTaskRequest = (payload: Record<string, unknown>) =>
  api('/api/tasks', 'POST', payload)

export const assignTaskRequest = (payload: Record<string, unknown>) =>
  api('/api/tasks/assign', 'POST', payload)

export type TaskSpaceAssignee = {
  userId: string
  username: string
  displayName: string
  role: string
  trellisDevId: string
  online: boolean
}

export const fetchTaskSpaceAssignees = (taskSpaceId: string) =>
  api<{ assignees?: TaskSpaceAssignee[] }>(
    `/api/task-spaces/${encodeURIComponent(taskSpaceId)}/assignees`,
  ).then((payload) => payload?.assignees || [])

export const fetchTaskSpaceListeners = (taskSpaceId: string) =>
  api<TaskSpaceListenerDetails>(`/api/task-spaces/${encodeURIComponent(taskSpaceId)}/listeners`)

export const changePassword = (payload: { currentPassword: string; newPassword: string }) =>
  api('/api/auth/password', 'POST', payload)

export const logout = () => api('/api/auth/logout', 'POST')

export const saveSavedView = (payload: {
  name: string
  filter: Record<string, unknown>
  teamId?: string
}) => api<{ view?: { id: string } }>('/api/saved-views', 'POST', payload)

export const deleteSavedView = (id: string, teamId?: string) =>
  api('/api/saved-views', 'DELETE', { id, ...(teamId ? { teamId } : {}) })

export const createDependency = (payload: {
  blocked: { taskSpaceId: string; executionTaskKey?: string; taskPath?: string }
  blocker: { taskSpaceId: string; executionTaskKey?: string; taskPath?: string }
  reason: string
  assigneeDecision?: { warningId: string; action: 'continue' | 'takeover' }
}) => api('/api/tasks/dependencies', 'POST', payload)

export const removeDependency = (
  id: string,
  assigneeDecision?: { warningId: string; action: 'continue' | 'takeover' },
) =>
  api('/api/tasks/dependencies', 'DELETE', {
    id,
    ...(assigneeDecision ? { assigneeDecision } : {}),
  })

export const fetchTaskOperation = (id: string) =>
  api<{ operation?: Record<string, unknown> }>(`/api/task-operations/${encodeURIComponent(id)}`)

export const retryTaskOperation = (id: string) =>
  api<Record<string, unknown>>(`/api/task-operations/${encodeURIComponent(id)}/retry`, 'POST', {})

export const cancelTaskOperation = (id: string) =>
  api<Record<string, unknown>>(`/api/task-operations/${encodeURIComponent(id)}/cancel`, 'POST', {})

export const fetchTaskOperations = (taskSpaceId: string) =>
  api<{ operations?: Record<string, unknown>[] }>(
    `/api/task-operations?taskSpaceId=${encodeURIComponent(taskSpaceId)}`,
  )
