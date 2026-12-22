const KIND_META = {
  requirement: { label: '需求', cls: 'requirement' },
  task: { label: '任务', cls: 'task' },
  bug: { label: '缺陷', cls: 'bug' },
  workOrder: { label: '工单', cls: 'work-order' },
}
const TYPE_ORDER = [3, 4, 2, 0]
const PRIORITIES = ['P0', 'P1', 'P2', 'P3']
const CATEGORY_WORK_TYPES = new Map([
  ['前端开发', 'frontend'],
  ['后端开发', 'backend'],
])

function workTypeFromCategory(category) {
  return CATEGORY_WORK_TYPES.get(String(category ?? '').trim()) || ''
}

const state = {
  items: [],
  auth: null,
  loading: false,
  busy: false,
  error: '',
  notice: '',
  selected: new Set(),
  userId: null,
  fetchedAt: null,
  projects: [],
  repositoryId: '',
  developersInfo: {
    repositoryId: '',
    currentDeveloper: null,
    developers: [],
    bindings: {},
    defaultAssignee: null,
    witopsUserId: null,
  },
  pending: [],
  previewItems: [],
  previewResults: [],
  pendingReload: null,
  filters: {
    types: [0, 2, 3, 4],
    code: '',
    name: '',
    priority: '',
    status: '',
    categories: '',
    allUsers: false,
  },
  filterOptions: { types: [], priorities: [], statuses: [], categories: [] },
}
const bridge = window.TrellisBridge.create()
const { chip, confirm } = window.TrellisUI
// 详情弹窗走插件自己的 /item-detail，不再依赖浏览器 WitOps 会话。
const linkDialog = window.WitopsLinkDialog?.create({ bridge }) ?? null
const detailDialog = window.WitopsDetail?.create({ bridge, linkDialog }) ?? null

function openLinkDialog(item, onDone) {
  if (!linkDialog || !item?.id) return
  void linkDialog.open(item, (result, task) => {
    onDone?.(result, task)
    if (!onDone) {
      state.notice = result?.mirrorError
        ? `已关联 ${task?.relativeDir || task?.taskKey}，但 task.json 镜像失败：${result.mirrorError}`
        : result?.syncStatus === 'db-only'
          ? `已关联 ${task?.relativeDir || task?.taskKey}（归档任务只写数据库）`
          : `已关联 ${task?.relativeDir || task?.taskKey}`
      void load(true)
    }
  })
}

function openItemDetail(item) {
  if (!detailDialog || !item?.id) return
  void detailDialog.open(item.type ?? 4, item.id)
}

function openStoryDetail(item, linked) {
  if (!detailDialog) return
  const id = item.storyId || (item.type === 3 ? item.id : '') || linked?.storyId || ''
  if (!id) return
  void detailDialog.open(3, id)
}

function byId(id) {
  return document.getElementById(id)
}

function on(id, type, handler) {
  const node = byId(id)
  if (!node) {
    console.warn(`[witops-core] 面板缺少元素 #${id}，跳过 ${type} 绑定`)
    return
  }
  node.addEventListener(type, handler)
}

let credentialsWidget = null
function mountCredentials() {
  const root = byId('credentials')
  if (!root || !window.TrellisCredentialsWidget) return
  credentialsWidget = window.TrellisCredentialsWidget.mount({
    root,
    request: bridge.request,
    systemId: 'witops',
  })
}
