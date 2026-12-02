async function load() {
  await Promise.all([loadStatus(), loadJobs()])
}

async function loadStatus() {
  try {
    state.status = await bridge.get('/status')
    renderConnection()
  } catch (error) {
    renderConnection(error.message)
  }
}

function renderConnection(error) {
  const node = byId('conn')
  const status = state.status
  node.classList.remove('tb-chip-ok', 'tb-chip-warn', 'tb-chip-danger')
  if (error || status?.error) {
    node.textContent = '连接异常'
    node.classList.add('tb-chip-danger')
    node.title = error || status.error
    return
  }
  if (!status?.configured) {
    node.textContent = '未配置'
    node.title = '点「设置」填写 Jenkins 地址、账号与密码'
    return
  }
  node.textContent = status.connection?.jenkinsVersion
    ? `Jenkins ${status.connection.jenkinsVersion}`
    : '已配置'
  node.classList.add('tb-chip-ok')
  node.title = `${status.baseUrl}（${status.username || '匿名'}）`
}

async function loadJobs() {
  try {
    const data = await bridge.get('/jobs')
    state.jobs = data.jobs || []
    renderJobs()
  } catch (error) {
    state.jobs = []
    renderJobs()
    byId('jobs-empty').textContent = error.message
    byId('jobs-empty').hidden = false
  }
}

function visibleJobs() {
  const filter = state.filter.trim().toLowerCase()
  if (!filter) return state.jobs
  return state.jobs.filter((job) => job.name.toLowerCase().includes(filter))
}

function renderJobs() {
  const list = byId('jobs')
  const jobs = visibleJobs()
  clear(
    list,
    ...jobs.map((job) =>
      el(
        'li',
        {
          class: job.name === state.selected ? 'job active' : 'job',
          dataset: { job: job.name },
          onclick: () => {
            void selectJob(job.name)
          },
        },
        [
          dot(job.status),
          el('span', { class: 'job-name', title: job.name, text: job.shortName || job.name }),
          job.view
            ? el('span', { class: 'view-tag', title: `视图 ${job.view}`, text: job.view })
            : null,
        ],
      ),
    ),
  )
  byId('jobs-empty').hidden = jobs.length > 0
  if (jobs.length) return
  byId('jobs-empty').textContent = state.jobs.length
    ? '没有匹配的 job'
    : state.status?.configured
      ? 'Jenkins 里没有可见的 job'
      : '尚未配置 Jenkins 连接，请点右上角「设置」'
}

async function selectJob(name) {
  state.selected = name
  renderJobs()
  stopPolling()
  try {
    state.job = await bridge.get(`/job?name=${encodeURIComponent(name)}`)
    renderJob()
    schedulePollIfBuilding()
  } catch (error) {
    clear(byId('job-body'), el('div', { class: 'tb-empty', text: error.message }))
  }
}

async function loadParameterOptions(definition, combo) {
  const job = state.job?.name
  if (!job) {
    combo.setError('先选择任务')
    return
  }
  try {
    const query = [
      `job=${encodeURIComponent(job)}`,
      `name=${encodeURIComponent(definition.name)}`,
      `class=${encodeURIComponent(definition.className || '')}`,
    ].join('&')
    const data = await bridge.get(`/param-values?${query}`)
    const values = (Array.isArray(data.values) ? data.values : []).map((value) => String(value))
    combo.setValues(values)
  } catch (error) {
    combo.setError(error.message)
  }
}

function parameterNode(definition) {
  const id = `param-${definition.name}`
  const description = definition.description ? ` · ${definition.description}` : ''
  const label = el('label', { for: id, text: `${definition.name}${description}` })
  if (definition.type === 'BooleanParameterDefinition') {
    const checked = definition.defaultValue === true || definition.defaultValue === 'true'
    return el('div', { class: 'field inline' }, [
      el('input', { id, name: definition.name, class: 'tb-check', type: 'checkbox', checked }),
      el('label', { for: id, text: `${definition.name}${description}` }),
    ])
  }
  // 动态参数（例如 List Git Branches 的 Branch）：可搜索的下拉框
  if (definition.dynamicChoices) {
    const combo = TrellisCombo.create({
      id,
      name: definition.name,
      value: definition.defaultValue,
      placeholder: '输入关键字过滤，或点右侧箭头选择',
    })
    combo.hint.textContent = '正在加载可选值…'
    void loadParameterOptions(definition, combo)
    return el('div', { class: 'field' }, [label, combo.root, combo.hint])
  }

  if (definition.type === 'ChoiceParameterDefinition' && definition.choices?.length) {
    const select = el(
      'select',
      { id, name: definition.name, class: 'tb-input' },
      definition.choices.map((choice) =>
        el('option', {
          value: String(choice),
          text: String(choice),
          selected: String(choice) === String(definition.defaultValue),
        }),
      ),
    )
    return el('div', { class: 'field' }, [label, select])
  }
  return el('div', { class: 'field' }, [
    label,
    el('input', {
      id,
      name: definition.name,
      class: 'tb-input',
      type: 'text',
      value: definition.defaultValue == null ? '' : String(definition.defaultValue),
    }),
  ])
}

function renderJob() {
  const job = state.job
  if (!job) return
  byId('job-title').textContent = job.name
  const last = job.lastBuild
  byId('job-meta').textContent = [
    job.description,
    last ? `最近构建 #${last.number} · ${timeAgo(last.timestamp)}` : '还没有构建记录',
  ]
    .filter(Boolean)
    .join(' · ')

  const lastValue = last
    ? `#${last.number} ${statusLabel(statusOfResult(last))}${last.building ? ' · 构建中' : ''}`
    : '—'
  const lastMeta = last
    ? `${timeAgo(last.timestamp)}${last.duration ? ` · 耗时 ${formatDuration(last.duration)}` : ''}`
    : ''

  const cards = el('div', { class: 'cards' }, [
    el('div', { class: 'card' }, [
      el('span', { class: 'label', text: '当前状态' }),
      el('span', { class: 'value' }, [dot(job.status), ` ${statusLabel(job.status)}`]),
    ]),
    el('div', { class: 'card' }, [
      el('span', { class: 'label', text: '最近构建' }),
      el('span', { class: 'value', text: lastValue }),
      el('span', { class: 'tb-muted tb-small', text: lastMeta }),
    ]),
    el('div', { class: 'card' }, [
      el('span', { class: 'label', text: '下次构建号' }),
      el('span', { class: 'value', text: job.nextBuildNumber ? `#${job.nextBuildNumber}` : '—' }),
    ]),
  ])

  const nodes = [cards]
  if (job.parameters?.length) {
    nodes.push(
      el('form', { id: 'build-form', class: 'params' }, [
        el('h2', { text: '构建参数' }),
        ...job.parameters.map(parameterNode),
      ]),
    )
  } else {
    nodes.push(el('p', { class: 'tb-muted tb-small', text: '该 job 没有构建参数。' }))
  }

  const result = el('div', { id: 'build-result', class: 'tb-muted tb-small result' })
  nodes.push(
    el('div', { class: 'actions' }, [
      el('button', {
        id: 'do-build',
        class: 'tb-btn',
        type: 'button',
        text: '开始构建',
        onclick: () => {
          void triggerBuild()
        },
      }),
      el('button', {
        id: 'do-stop',
        class: 'tb-btn tb-btn-danger tb-btn-sm',
        type: 'button',
        text: '中止最近构建',
        disabled: !last,
        onclick: () => {
          void stopBuild()
        },
      }),
      el('button', {
        id: 'do-log',
        class: 'tb-btn tb-btn-ghost tb-btn-sm',
        type: 'button',
        text: '控制台日志',
        disabled: !last,
        onclick: () => {
          void showLog(last?.number)
        },
      }),
      el('button', {
        id: 'do-artifacts',
        class: 'tb-btn tb-btn-ghost tb-btn-sm',
        type: 'button',
        text: '产物',
        disabled: !last,
        onclick: () => {
          void showArtifacts(last?.number)
        },
      }),
    ]),
  )
  nodes.push(result)
  clear(byId('job-body'), ...nodes)
}

