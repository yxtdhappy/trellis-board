window.AccountsPanel = window.AccountsPanel || {}
;(() => {
  const { el, button, chip, table } = window.TrellisUI
  const { byId, format } = window.AccountsPanel
  const tableRoot = table({
    columns: [
      { title: '账号', render: (account) => el('strong', { text: account.username }) },
      { title: '备注', className: 'tb-muted', render: (account) => account.note || '—' },
      {
        title: '密码',
        render: (account) =>
          account.hasPassword ? chip('已设置', 'ok') : chip('未设置', 'warn'),
      },
      { title: '更新时间', className: 'tb-muted', render: (account) => format.timeText(account.updatedAt) },
      {
        title: '',
        className: 'tb-table-actions',
        render: (account) => [
          button({
            label: '编辑',
            variant: 'ghost',
            size: 'sm',
            onClick: () => window.AccountsPanel.accountDialog.open(account),
          }),
          button({
            label: '设密码',
            variant: 'ghost',
            size: 'sm',
            onClick: () => window.AccountsPanel.accountDialog.openPassword(account),
          }),
          button({
            label: '删除',
            variant: 'danger',
            size: 'sm',
            onClick: () => window.AccountsPanel.accountDialog.remove(account),
          }),
        ],
      },
    ],
    empty: '还没有账号，点「新建账号」添加 AD 账号。',
  })

  window.AccountsPanel.accountsView = {
    mount() {
      byId('accounts-table').append(tableRoot.root)
    },
    render(accounts) {
      tableRoot.render(accounts)
    },
  }
})()
