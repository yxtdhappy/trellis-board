window.AccountsPanel = window.AccountsPanel || {}
;(() => {
  const bridge = window.TrellisBridge.create()
  window.AccountsPanel.api = {
    bridge,
    async load() {
      const [accountsPayload, systemsPayload, presetsPayload] = await Promise.all([
        bridge.get('/accounts'),
        bridge.get('/systems'),
        bridge.get('/presets'),
      ])
      return {
        accounts: accountsPayload.accounts ?? [],
        systems: systemsPayload.systems ?? [],
        presets: presetsPayload.presets ?? [],
      }
    },
    saveAccount(payload) {
      return bridge.post('/accounts', payload)
    },
    savePassword(payload) {
      return bridge.post('/accounts/password', payload)
    },
    deleteAccount(id) {
      return bridge.delete('/accounts', { id })
    },
    saveSystem(payload) {
      return bridge.post('/systems', payload)
    },
    deleteSystem(id) {
      return bridge.delete('/systems', { id })
    },
    onInit(handler) {
      bridge.onInit(handler)
    },
  }
})()
