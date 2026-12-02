/**
 * 统一账号面板 bootstrap：只负责加载数据、挂载视图、切换 Tab 与全局事件。
 * 业务表单在 dialogs/，列表渲染在 views/，状态与 bridge 在 core/。
 */
window.AccountsPanel = window.AccountsPanel || {}
;(() => {
  const { byId, store, api, accountsView, systemsView, accountDialog, systemDialog } =
    window.AccountsPanel
  const { toast } = window.TrellisUI

  accountsView.mount()
  systemsView.mount()

  async function load() {
    try {
      const data = await api.load()
      store.patch(data)
      systemDialog.renderPresets()
      render()
    } catch (error) {
      toast(error.message, 'error')
    }
  }

  function renderMeta() {
    const { accounts, systems } = store.state
    const missing = accounts.filter((account) => !account.hasPassword).length
    byId('meta').textContent = `${accounts.length} 个账号 · ${systems.length} 个系统${
      missing ? ` · ${missing} 个账号未设密码` : ''
    }`
  }

  function render() {
    renderMeta()
    accountsView.render(store.state.accounts)
    systemsView.render(store.state.systems)
  }

  function switchTab(tab) {
    store.state.tab = tab
    byId('tab-accounts').classList.toggle('is-active', tab === 'accounts')
    byId('tab-systems').classList.toggle('is-active', tab === 'systems')
    byId('view-accounts').hidden = tab !== 'accounts'
    byId('view-systems').hidden = tab !== 'systems'
  }

  accountDialog.init({ reload: load, switchTab })
  systemDialog.init({ reload: load })

  byId('tab-accounts').addEventListener('click', () => switchTab('accounts'))
  byId('tab-systems').addEventListener('click', () => switchTab('systems'))
  byId('refresh').addEventListener('click', () => void load())
  byId('new-account').addEventListener('click', () => accountDialog.open(null))
  byId('new-system').addEventListener('click', () => systemDialog.open(null))

  api.onInit(() => {
    if (store.state.initialized) return
    store.state.initialized = true
    void load()
  })
})()
