function bindStatic() {
  byId('search').addEventListener('input', (event) => {
    state.filter = event.target.value
    renderJobs()
  })
  byId('refresh-jobs').addEventListener('click', () => {
    void load()
  })
  byId('show-settings').addEventListener('click', openSettings)
  byId('show-queue').addEventListener('click', () => {
    void showQueue()
  })
  byId('save-settings').addEventListener('click', () => {
    void saveSettings()
  })
  byId('clear-password').addEventListener('click', () => {
    void clearPassword()
  })
  for (const button of document.querySelectorAll('[data-close]')) {
    button.addEventListener('click', () => {
      button.closest('dialog')?.close()
    })
  }
}

bindStatic()

let credentialsWidget = null
function mountCredentials() {
  const root = byId('credentials')
  if (!root || !window.TrellisCredentialsWidget) return
  credentialsWidget = window.TrellisCredentialsWidget.mount({
    root,
    request: (method, path, body) => bridge.request(method, path, body),
    systemId: 'jenkins',
  })
}

mountCredentials()
window.parent.postMessage({ type: 'trellis:ready' }, '*')
