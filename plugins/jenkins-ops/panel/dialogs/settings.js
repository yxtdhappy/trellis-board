function openSettings() {
  const status = state.status || {}
  byId('set-base-url').value = status.baseUrl || ''
  byId('set-username').value = status.username || ''
  byId('set-password').value = ''
  byId('set-verify-tls').checked = status.verifyTls !== false
  byId('set-filter').value = (status.jobFilter || []).join(', ')
  byId('set-views').value = (status.views || []).join(', ')
  byId('settings-hint').textContent = status.hasPassword
    ? '已保存密码，留空表示不修改。插件会用账号密码走表单登录换会话。'
    : '还没有保存密码。填写 Jenkins 登录账号与密码，插件会自己登录。'
  byId('settings-dialog').showModal()
}

async function saveSettings() {
  const hint = byId('settings-hint')
  hint.textContent = '保存中…'
  try {
    await bridge.post('/settings', {
      baseUrl: byId('set-base-url').value.trim(),
      username: byId('set-username').value.trim(),
      verifyTls: byId('set-verify-tls').checked,
      jobFilter: byId('set-filter').value,
      views: byId('set-views').value,
    })
    const password = byId('set-password').value.trim()
    if (password) await bridge.post('/password', { password })
    byId('settings-dialog').close()
    toast('设置已保存', 'ok')
    await load()
    if (state.selected) await selectJob(state.selected)
    await credentialsWidget?.refresh()
  } catch (error) {
    hint.textContent = error.message
    toast(error.message, 'bad')
  }
}

async function clearPassword() {
  try {
    await bridge.post('/password/clear')
    byId('set-password').value = ''
    byId('settings-hint').textContent = '密码已清除。'
    await loadStatus()
    await credentialsWidget?.refresh()
  } catch (error) {
    toast(error.message, 'bad')
  }
}
