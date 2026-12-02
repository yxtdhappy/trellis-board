window.AccountsPanel = window.AccountsPanel || {}
window.AccountsPanel.store = {
  state: {
    accounts: [],
    systems: [],
    presets: [],
    tab: 'accounts',
    initialized: false,
  },
  patch(values) {
    Object.assign(this.state, values)
  },
}
