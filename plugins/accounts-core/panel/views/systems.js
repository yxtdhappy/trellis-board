window.AccountsPanel = window.AccountsPanel || {}
;(() => {
  const { el, button, chip, table } = window.TrellisUI
  const { byId, store, format } = window.AccountsPanel
  const tableRoot = table({
    columns: [
      {
        title: '系统',
        render: (system) => [
          el('strong', { text: system.name }),
          el('div', { class: 'tb-muted tb-small', text: system.id }),
        ],
      },
      { title: '地址', className: 'tb-muted', render: (system) => system.baseUrl || '—' },
      {
        title: '账号',
        render: (system) => format.accountName(store.state.accounts, system.accountId),
      },
      {
        title: '状态',
        render: (system) => (system.enabled ? chip('启用', 'ok') : chip('禁用')),
      },
      {
        title: '',
        className: 'tb-table-actions',
        render: (system) => [
          button({
            label: '编辑',
            variant: 'ghost',
            size: 'sm',
            onClick: () => window.AccountsPanel.systemDialog.open(system),
          }),
          button({
            label: '删除',
            variant: 'danger',
            size: 'sm',
            onClick: () => window.AccountsPanel.systemDialog.remove(system),
          }),
        ],
      },
    ],
    empty: '还没有绑定系统。在 jenkins-ops / witops-core 的配置里填 accountSystemId 后在这里绑定。',
  })

  window.AccountsPanel.systemsView = {
    mount() {
      byId('systems-table').append(tableRoot.root)
    },
    render(systems) {
      tableRoot.render(systems)
    },
  }
})()
