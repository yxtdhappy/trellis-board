window.AccountsPanel = window.AccountsPanel || {}
;(() => {
  const { el, field, confirm, toast } = window.TrellisUI
  const { byId, api } = window.AccountsPanel
  const dialog = byId('account-dialog')
  let reload = async () => {}
  let switchTab = () => {}

  const usernameInput = el('input', {
    class: 'tb-input',
    id: 'account-username',
    maxlength: '64',
  })
  const noteInput = el('input', { class: 'tb-input', id: 'account-note', maxlength: '200' })
  const passwordInput = el('input', {
    class: 'tb-input',
    id: 'account-password',
    type: 'password',
    autocomplete: 'new-password',
  })

  const usernameField = field({
    label: '账号（AD 用户名）',
    control: usernameInput,
    htmlFor: 'account-username',
  })
  const noteField = field({ label: '备注', control: noteInput, htmlFor: 'account-note' })
  const passwordField = field({
    label: '密码',
    control: passwordInput,
    htmlFor: 'account-password',
    hint: '留空表示不修改已保存的密码',
  })

  byId('field-username').append(usernameField.root)
  byId('field-note').append(noteField.root)
  byId('field-password').append(passwordField.root)

  function open(account) {
    const editing = Boolean(account)
    dialog.setAttribute('title', editing ? '编辑账号' : '新建账号')
    dialog.dataset.accountId = editing ? account.id : ''
    usernameInput.value = editing ? account.username : ''
    noteInput.value = editing ? (account.note ?? '') : ''
    passwordInput.value = ''
    usernameField.setHint('')
    passwordField.root.hidden = editing
    dialog.showModal()
    usernameInput.focus()
  }

  function openPassword(account) {
    open(account)
    dialog.setAttribute('title', `设置密码 · ${account.username}`)
    passwordField.root.hidden = false
    passwordInput.focus()
  }

  async function save() {
    const id = dialog.dataset.accountId || ''
    const username = usernameInput.value.trim()
    const note = noteInput.value.trim()
    const password = passwordInput.value
    if (!username) {
      usernameField.setError('账号不能为空')
      usernameInput.focus()
      return
    }
    usernameField.setHint('')
    try {
      const saved = await api.saveAccount({ id: id || undefined, username, note })
      const accountId = saved.account?.id
      if (password && accountId) {
        await api.savePassword({ id: accountId, password })
      }
      dialog.close()
      toast(id ? '账号已更新' : '账号已创建', 'ok')
      await reload()
    } catch (error) {
      toast(error.message, 'error')
    }
  }

  async function remove(account) {
    const ok = await confirm({
      title: '删除账号',
      message: `删除账号「${account.username}」？已绑定的系统会失去凭据。`,
      okText: '删除',
      danger: true,
    })
    if (!ok) return
    try {
      await api.deleteAccount(account.id)
      toast('账号已删除', 'ok')
      await reload()
    } catch (error) {
      toast(error.message, 'error')
      if (error.message.includes('仍被系统引用')) switchTab('systems')
    }
  }

  window.AccountsPanel.accountDialog = {
    init(deps = {}) {
      if (deps.reload) reload = deps.reload
      if (deps.switchTab) switchTab = deps.switchTab
    },
    open,
    openPassword,
    save,
    remove,
  }

  dialog.addEventListener('ok', () => void save())
})()
