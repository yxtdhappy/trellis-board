/**
 * 手动关联 Trellis 任务（经典脚本）。
 *
 * 数据来自 `GET /trellis-tasks`，写入走 `POST/DELETE /link`。
 * 关联的权威事实在 DB，活跃任务额外镜像到 task.json；归档任务只写 DB。
 */
;(function (global) {
  const ARCHIVED_HINT = '已归档任务只写数据库，不会再修改 task.json'

  function create({ bridge }) {
    const doc = global.document
    const ui = {
      item: null,
      onDone: null,
      tasks: [],
      selected: '',
      loading: false,
      saving: false,
      seq: 0,
    }

    function byId(id) {
      return doc.getElementById(id)
    }

    function dialogNode() {
      return byId('link-dialog')
    }

    function hint(message, tone = 'muted') {
      const node = byId('link-hint')
      if (!node) return
      node.textContent = message || ''
      node.className = tone === 'error' ? 'link-hint is-error' : 'link-hint'
    }

    function describeError(error) {
      const code = error?.code || ''
      if (code === 'TRELLIS_TASK_OCCUPIED') {
        return '该 Trellis 任务已关联其它 WitOps 工作项，请先解除原关联'
      }
      if (code === 'WITOPS_ITEM_LINKED') {
        const taskKey = error?.detail?.taskKey
        return taskKey ? `当前工作项已关联 ${taskKey}，请先解除原关联` : '当前工作项已关联其它任务'
      }
      if (code === 'TRELLIS_TASK_UID_MISSING') return '该任务缺少 uid/id，无法建立稳定关联'
      if (code === 'EXTERNAL_REF_CONFLICT') return '该工作项已被其它任务占用，请先解除原关联'
      if (code === 'TRELLIS_TASK_NOT_FOUND') return '任务不存在，可能已被删除或未同步'
      if (error?.status === 401) return '没有外部关联权限，请检查插件配置'
      return error?.message || '操作失败'
    }

    function projectSelect() {
      const select = byId('link-project')
      if (!select) return ''
      select.replaceChildren()
      for (const project of ui.projects ?? []) {
        const option = doc.createElement('option')
        option.value = project.repositoryId
        option.textContent = project.name || project.repositoryId
        option.selected = project.repositoryId === ui.repositoryId
        select.append(option)
      }
      return select.value || ui.repositoryId || ''
    }

    async function ensureProjects() {
      const appState = typeof state !== 'undefined' ? state : null
      if (Array.isArray(appState?.projects) && appState.projects.length) {
        ui.projects = appState.projects
        ui.repositoryId = appState.repositoryId || appState.projects[0]?.repositoryId || ''
        return
      }
      try {
        const data = await bridge.get('/projects')
        ui.projects = Array.isArray(data?.projects) ? data.projects : []
        ui.repositoryId = data?.defaultRepositoryId || ui.projects[0]?.repositoryId || ''
      } catch {
        ui.projects = []
        ui.repositoryId = ''
      }
    }

    function taskRow(task) {
      const row = doc.createElement('button')
      row.type = 'button'
      row.className = 'link-row'
      row.dataset.taskKey = task.taskKey
      row.disabled = ui.saving
      if (task.taskKey === ui.selected) row.classList.add('is-selected')

      const main = doc.createElement('div')
      main.className = 'link-row-main'
      const title = doc.createElement('span')
      title.className = 'link-row-title'
      title.textContent = task.title || task.relativeDir || task.taskKey
      main.append(title)
      const meta = doc.createElement('span')
      meta.className = 'link-row-meta'
      meta.textContent = [task.relativeDir, task.status, task.assignee].filter(Boolean).join(' · ')
      main.append(meta)

      const side = doc.createElement('div')
      side.className = 'link-row-side'
      if (task.archived) {
        const archived = doc.createElement('span')
        archived.className = 'link-chip is-archived'
        archived.textContent = '已归档'
        side.append(archived)
      }
      if (task.witops) {
        const occupied = doc.createElement('span')
        occupied.className = 'link-chip is-occupied'
        occupied.textContent = task.witops.code ? `已关联 ${task.witops.code}` : '已被占用'
        side.append(occupied)
        row.disabled = true
        row.title = '该任务已被其它 WitOps 工作项关联'
      } else if (task.taskKey === ui.selected) {
        const picked = doc.createElement('span')
        picked.className = 'link-chip is-picked'
        picked.textContent = '已选择'
        side.append(picked)
      }

      row.append(main, side)
      row.addEventListener('click', () => {
        if (row.disabled) return
        ui.selected = task.taskKey
        renderList()
        hint(task.archived ? ARCHIVED_HINT : '')
      })
      return row
    }

    function renderList() {
      const root = byId('link-list')
      if (!root) return
      root.replaceChildren()
      if (ui.loading) {
        const loading = doc.createElement('p')
        loading.className = 'tb-muted tb-small'
        loading.textContent = '加载任务…'
        root.append(loading)
        return
      }
      if (!ui.tasks.length) {
        const empty = doc.createElement('p')
        empty.className = 'tb-muted tb-small'
        empty.textContent = '没有匹配的 Trellis 任务'
        root.append(empty)
        return
      }
      for (const task of ui.tasks) root.append(taskRow(task))
    }

    async function load() {
      const seq = ++ui.seq
      ui.loading = true
      renderList()
      const repositoryId = projectSelect()
      const query = byId('link-search')?.value?.trim() ?? ''
      const includeArchived = byId('link-archived')?.checked !== false
      try {
        const params = new URLSearchParams({ repositoryId, limit: '200' })
        if (query) params.set('query', query)
        if (includeArchived) params.set('includeArchived', '1')
        const data = await bridge.get(`/trellis-tasks?${params.toString()}`)
        if (seq !== ui.seq) return
        ui.tasks = Array.isArray(data?.items) ? data.items : []
        ui.loading = false
        renderList()
        if (data?.truncated) hint('结果较多，仅显示前 200 条，请用关键词缩小范围')
      } catch (error) {
        if (seq !== ui.seq) return
        ui.loading = false
        ui.tasks = []
        renderList()
        hint(describeError(error), 'error')
      }
    }

    async function submit() {
      if (ui.saving) return
      const task = ui.tasks.find((item) => item.taskKey === ui.selected)
      if (!task) {
        hint('请先选择一个 Trellis 任务', 'error')
        return
      }
      if (!ui.item?.id) return
      ui.saving = true
      hint('正在关联…')
      renderList()
      try {
        const result = await bridge.post('/link', {
          type: Number(ui.item.type ?? 4),
          id: String(ui.item.id),
          taskKey: task.taskKey,
        })
        ui.saving = false
        dialogNode()?.close('linked')
        ui.onDone?.(result, task)
        hint('')
      } catch (error) {
        ui.saving = false
        renderList()
        hint(describeError(error), 'error')
      }
    }

    async function open(item, onDone = null) {
      const dialog = dialogNode()
      if (!dialog || !item?.id) return
      ui.item = item
      ui.onDone = onDone
      ui.tasks = []
      ui.selected = ''
      ui.loading = false
      ui.saving = false
      ui.seq += 1
      byId('link-search').value = ''
      byId('link-archived').checked = true
      hint('')
      renderList()
      if (!dialog.open) dialog.showModal()
      await ensureProjects()
      projectSelect()
      await load()
    }

    function bind() {
      const dialog = dialogNode()
      if (!dialog) return
      dialog.addEventListener('ok', () => void submit())
      // load() 里的 projectSelect() 会用 ui.repositoryId 重建下拉框，
      // 必须先记录用户的选择，否则每次切换都会被重置回默认项目。
      byId('link-project')?.addEventListener('change', () => {
        const select = byId('link-project')
        if (select?.value) ui.repositoryId = select.value
        void load()
      })
      byId('link-archived')?.addEventListener('change', () => void load())
      let timer = null
      byId('link-search')?.addEventListener('input', () => {
        clearTimeout(timer)
        timer = setTimeout(() => void load(), 250)
      })
      dialog.addEventListener('close', () => {
        ui.seq += 1
        ui.saving = false
      })
    }

    bind()

    return {
      open,
      reload: load,
      get item() {
        return ui.item
      },
    }
  }

  global.WitopsLinkDialog = { create }
})(typeof window === 'undefined' ? globalThis : window)
