window.AccountsPanel = window.AccountsPanel || {}
;(() => {
  const { el, field, confirm, toast } = window.TrellisUI
  const { byId, store, api } = window.AccountsPanel
  const dialog = byId('system-dialog')
  let reload = async () => {}

  const systemNameInput = el('input', { class: 'tb-input', id: 'system-name', maxlength: '80' })
  const systemBaseUrlInput = el('input', {
    class: 'tb-input',
    id: 'system-baseurl',
    placeholder: 'https://ci.example.com',
  })
  const systemNoteInput = el('input', { class: 'tb-input', id: 'system-note', maxlength: '200' })
  const accountSelect = el('select', { class: 'tb-input', id: 'system-account' })

  const systemNameField = field({
    label: '显示名',
    control: systemNameInput,
    htmlFor: 'system-name',
  })
  const systemBaseUrlField = field({
    label: '默认地址',
    control: systemBaseUrlInput,
    htmlFor: 'system-baseurl',
    hint: '留空则用消费方插件自己的地址',
  })
  const systemAccountField = field({
    label: '绑定账号',
    control: accountSelect,
    htmlFor: 'system-account',
  })
  const systemNoteField = field({
    label: '备注',
    control: systemNoteInput,
    htmlFor: 'system-note',
  })

  byId('field-system-name').append(systemNameField.root)
  byId('field-system-baseurl').append(systemBaseUrlField.root)
  byId('field-system-account').append(systemAccountField.root)
  byId('field-system-note').append(systemNoteField.root)

  // 系统 id 用可搜索下拉框；预设来自插件 config.systemPresets，实际 id 仍可手填。
  const systemIdCombo = window.TrellisCombo.create({
    id: 'system-id',
    name: 'system-id',
    placeholder: 'jenkins / witops',
    onChange: (value) => {
      const preset = store.state.presets.find((item) => item.id === value)
      if (preset?.name && !systemNameInput.value.trim()) systemNameInput.value = preset.name
    },
  })
  const systemIdField = field({
    label: '系统 id',
    control: systemIdCombo.root,
    htmlFor: 'system-id',
  })
  byId('field-system-id').append(systemIdField.root, systemIdCombo.hint)

  function renderPresets() {
    systemIdCombo.setOptions(
      store.state.presets.map((preset) => ({
        value: preset.id,
        label: preset.name ? `${preset.id} · ${preset.name}` : preset.id,
      })),
    )
    const labels = store.state.presets.map((preset) =>
      preset.bound ? `${preset.id}（已绑定）` : preset.id,
    )
    systemIdCombo.setHint(
      labels.length
        ? `可选：${labels.join('、')}；需与插件配置的 accountSystemId 一致。`
        : 'id 需与插件配置的 accountSystemId 一致。',
    )
  }

  function fillAccountOptions(selectedId) {
    accountSelect.replaceChildren(
      el('option', { value: '' }, '（未绑定）'),
      ...store.state.accounts.map((account) =>
        el('option', { value: account.id }, `${account.username}（${account.id}）`),
      ),
    )
    accountSelect.value = selectedId || ''
  }

  function open(system) {
    const editing = Boolean(system)
    dialog.setAttribute('title', editing ? '编辑系统' : '新建系统')
    dialog.dataset.systemId = editing ? system.id : ''
    systemIdCombo.setValue(editing ? system.id : '')
    systemIdCombo.setReadOnly(editing)
    systemNameInput.value = editing ? system.name : ''
    systemBaseUrlInput.value = editing ? (system.baseUrl ?? '') : ''
    systemNoteInput.value = editing ? (system.note ?? '') : ''
    byId('system-enabled').checked = editing ? system.enabled : true
    fillAccountOptions(editing ? system.accountId : '')
    dialog.showModal()
    systemIdCombo.focus()
  }

  async function save() {
    const id = systemIdCombo.value.trim()
    if (!id) {
      systemIdField.setError('系统 id 不能为空')
      systemIdCombo.setError('系统 id 不能为空')
      systemIdCombo.focus()
      return
    }
    systemIdField.setHint('')
    const payload = {
      id,
      name: systemNameInput.value.trim(),
      baseUrl: systemBaseUrlInput.value.trim(),
      accountId: accountSelect.value,
      note: systemNoteInput.value.trim(),
      enabled: byId('system-enabled').checked,
    }
    try {
      await api.saveSystem(payload)
      dialog.close()
      toast('系统绑定已保存', 'ok')
      await reload()
    } catch (error) {
      toast(error.message, 'error')
    }
  }

  async function remove(system) {
    const ok = await confirm({
      title: '删除系统绑定',
      message: `删除系统「${system.name}」的绑定？`,
      okText: '删除',
      danger: true,
    })
    if (!ok) return
    try {
      await api.deleteSystem(system.id)
      toast('系统绑定已删除', 'ok')
      await reload()
    } catch (error) {
      toast(error.message, 'error')
    }
  }

  window.AccountsPanel.systemDialog = {
    init(deps = {}) {
      if (deps.reload) reload = deps.reload
    },
    renderPresets,
    open,
    save,
    remove,
  }

  dialog.addEventListener('ok', () => void save())
})()
