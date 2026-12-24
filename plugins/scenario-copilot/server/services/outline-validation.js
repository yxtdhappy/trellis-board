/**
 * 大纲 ↔ 源码/证据一致性校验。
 *
 * 生成 spec 前能拿到的证据只有插件侧可读的那些：页面快照（`<workspace>/runs/*.snapshot.json`）、
 * `knowledgePath` 指向的领域知识 / app-contract，以及大纲自身。这里只做**证据驱动**的通用校验：
 * - 组件库级事实（weareint-web-tools 没有 `.ve-*` 分页类，分页是 `.weint-pagination` / `.ant-pagination-*`）；
 * - 快照里同一组件渲染在其他家族下（如大纲写 `.weint-select`，快照是 `.ant-select`）；
 * - 知识库「明确不存在」段落列出的类/文案；
 * - 大纲自身可判定的矛盾：占位文案（请输入/请选择）兜底校验提示、`maxlength` 截断使超长提示不可达、
 *   默认排序字段首次点击方向与「默认已降序、再点切升序」自相矛盾。
 *
 * 缺少证据的规则一律不猜（不产生告警）；需要 mom-cli 侧补数据源的项见 README 的全量说明。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

const LIBRARY_FAMILIES = ['ant', 've', 'weint', 'el', 'vxe', 'ivu']
const WEAREINT_VE_PREFIXES = ['ve-table', 've-checkbox', 've-scrollbar', 've-loading']
// weareint-web-tools 源码里这些组件的真实类名（库级事实，不针对具体页面）。
const WEAREINT_COMPONENT_HINTS = {
  pagination: '.weint-pagination（容器）/ .ant-pagination-*（分页项）',
  select: '.weint-select / .weint-select-container',
  dialog: '.weint-dialog.dialog-active',
  card: '.weint-card',
  tag: '.weint-tag',
  tree: '.weint-tree-container',
  search: '.search-card',
}
const FILE_EXTENSIONS = new Set([
  'md',
  'txt',
  'js',
  'mjs',
  'cjs',
  'ts',
  'vue',
  'json',
  'spec',
  'png',
  'zip',
  'css',
  'less',
  'html',
])
const CLASS_TOKEN = /(?<![\w./-])\.([A-Za-z][\w-]*)/g
const LEGACY_ANTD_CLASSES = [
  {
    modern: /^ant-select-item(?:-option)?$/,
    legacy: ['ant-select-selection', 'ant-select-dropdown-menu-item'],
    hint: '.ant-select-dropdown-menu-item / li[role=option]',
  },
  {
    modern: /^ant-picker(?:-.*)?$/,
    legacy: ['ant-calendar-picker', 'ant-calendar'],
    hint: '.ant-calendar-*（AntD 1.7.8）',
  },
]

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function outlineLines(content) {
  return String(content ?? '').split(/\r?\n/)
}

function outlineClasses(content) {
  const lines = outlineLines(content)
  const found = []
  lines.forEach((line, index) => {
    for (const match of line.matchAll(CLASS_TOKEN)) {
      const token = match[1]
      if (!token || FILE_EXTENSIONS.has(token.toLowerCase())) continue
      found.push({ line: index + 1, token })
    }
  })
  return found
}

function snapshotClassesOf(snapshot) {
  const classes = new Set()
  if (!snapshot || typeof snapshot !== 'object') return classes
  const elements = Array.isArray(snapshot.elements) ? snapshot.elements : []
  for (const element of elements) {
    for (const token of String(element?.cls || '').split(/[\s.]+/)) {
      const name = token.replace(/^\./, '')
      if (name) classes.add(name)
    }
    for (const match of String(element?.selector || '').matchAll(/\.([A-Za-z][\w-]*)/g)) {
      classes.add(match[1])
    }
  }
  return classes
}

function appContractClassesOf(appContract) {
  const classes = new Set()
  if (!appContract || typeof appContract !== 'object') return classes
  const components = Array.isArray(appContract.components) ? appContract.components : []
  for (const component of components) {
    for (const selector of Array.isArray(component?.selectors) ? component.selectors : []) {
      const name = String(selector || '')
        .trim()
        .replace(/^\./, '')
      if (name) classes.add(name)
    }
  }
  return classes
}

function snapshotTexts(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return []
  const texts = []
  for (const item of Array.isArray(snapshot.textSample) ? snapshot.textSample : []) {
    if (text(item)) texts.push(text(item))
  }
  for (const element of Array.isArray(snapshot.elements) ? snapshot.elements : []) {
    for (const key of ['text', 'name', 'placeholder', 'title']) {
      if (text(element?.[key])) texts.push(text(element[key]))
    }
  }
  return texts
}

function appContractTexts(appContract) {
  if (!appContract || typeof appContract !== 'object') return []
  const texts = []
  for (const component of Array.isArray(appContract.components) ? appContract.components : []) {
    for (const label of Array.isArray(component?.labels) ? component.labels : []) {
      if (text(label)) texts.push(text(label))
    }
  }
  return texts
}

function libraryFamilyOf(token) {
  const lower = token.toLowerCase()
  for (const family of LIBRARY_FAMILIES) {
    if (lower.startsWith(`${family}-`)) return family
  }
  return ''
}

/** 同一组件在其他组件库家族下的真实类名，例如 `.ve-pagination` → `.ant-pagination-item`。 */
function alternativeClasses(snapshotClasses, family, component) {
  if (!component) return []
  const hits = []
  for (const cls of snapshotClasses) {
    const owner = libraryFamilyOf(cls)
    if (!owner || owner === family) continue
    if (!cls.toLowerCase().startsWith(`${owner}-${component}`)) continue
    hits.push(cls)
  }
  return [...new Set(hits)].sort((a, b) => a.length - b.length || a.localeCompare(b))
}

function checkWeareintVeClasses(lines, context, issues) {
  for (const { line, token } of outlineClasses(lines.join('\n'))) {
    const lower = token.toLowerCase()
    if (!lower.startsWith('ve-')) continue
    if (WEAREINT_VE_PREFIXES.some((prefix) => lower.startsWith(prefix))) continue
    if (context.knownClasses.has(token)) continue
    const component = lower.slice('ve-'.length).split('-')[0]
    const hint = WEAREINT_COMPONENT_HINTS[component]
    const alternatives = alternativeClasses(context.snapshotClasses, 've', component)
    const altText = alternatives.length
      ? `；页面快照中可见 ${alternatives
          .slice(0, 3)
          .map((name) => `.${name}`)
          .join('、')}`
      : ''
    issues.push({
      code: 'weareint-class-unknown',
      severity: 'block',
      line,
      message: `大纲类 .${token} 不存在于 weareint-web-tools${
        hint ? `（应使用 ${hint}）` : ''
      }${altText}`,
    })
  }
}

// 库级跨家族冲突（同样来自组件库配方，不是任务特例）：大纲用了 A 库的类，但快照页面渲染的是 B 库的同一组件。
// 只列会真正导致定位不到的组合，不把「快照当前状态没出现的合法类」当告警。
const SNAPSHOT_FAMILY_CONFLICTS = [
  {
    outline: /^weint-select$/,
    family: 'weint',
    component: 'select',
    snapshotFamily: 'ant',
    hint: '页面下拉是 AntD a-select（.ant-select-*），不是 WeintSelect',
  },
  {
    outline: /^ant-checkbox-(?:wrapper|inner|input)$/,
    family: 'ant',
    component: 'checkbox',
    snapshotFamily: 've',
    hint: '行勾选是 ve-checkbox（.ve-checkbox-*），不是 AntD .ant-checkbox-*',
  },
]

function checkSnapshotFamilyMismatch(lines, context, issues) {
  if (context.snapshotClasses.size === 0) return
  for (const { line, token } of outlineClasses(lines.join('\n'))) {
    if (context.knownClasses.has(token)) continue
    for (const rule of SNAPSHOT_FAMILY_CONFLICTS) {
      if (!rule.outline.test(token)) continue
      const alternatives = alternativeClasses(
        context.snapshotClasses,
        rule.family,
        rule.component,
      ).filter((name) => libraryFamilyOf(name) === rule.snapshotFamily)
      if (alternatives.length === 0) continue
      issues.push({
        code: 'snapshot-class-family-mismatch',
        severity: 'warn',
        line,
        message: `大纲类 .${token} 未出现在页面快照中：${rule.hint}；快照中可见 ${alternatives
          .slice(0, 3)
          .map((name) => `.${name}`)
          .join('、')}`,
      })
    }
  }
}

function checkLegacyAntdVersion(lines, context, issues) {
  if (context.snapshotClasses.size === 0) return
  for (const { line, token } of outlineClasses(lines.join('\n'))) {
    if (!token.toLowerCase().startsWith('ant-')) continue
    for (const rule of LEGACY_ANTD_CLASSES) {
      if (!rule.modern.test(token)) continue
      const legacyPresent = rule.legacy.some((name) => context.snapshotClasses.has(name))
      if (!legacyPresent) continue
      if (context.knownClasses.has(token)) continue
      issues.push({
        code: 'antd-version-class-mismatch',
        severity: 'block',
        line,
        message: `大纲类 .${token} 是 AntD 4+ 类名；页面快照是 AntD 1.x 结构（存在 .${rule.legacy[0]}），应改用 ${rule.hint}`,
      })
    }
  }
}

function knowledgeAppliesToOutline(knowledgeText, content) {
  const routes = [...String(knowledgeText ?? '').matchAll(/#\/[\w/-]+/g)].map((match) => match[0])
  if (routes.length === 0) return true
  return routes.some((route) => content.includes(route))
}

function checkKnowledgeForbidden(lines, context, issues) {
  const knowledge = String(context.knowledgeText ?? '')
  if (!knowledge || !knowledgeAppliesToOutline(knowledge, lines.join('\n'))) return
  const seen = new Set()
  for (const knowledgeLine of outlineLines(knowledge)) {
    if (!/不存在/.test(knowledgeLine)) continue
    const tokens = []
    for (const match of knowledgeLine.matchAll(
      /「([^」]{1,40})」|“([^”]{1,40})”|`([^`]{1,40})`/g,
    )) {
      const value = text(match[1] || match[2] || match[3])
      if (value) tokens.push({ value, selector: false })
    }
    for (const match of knowledgeLine.matchAll(/(?<![\w./-])\.([A-Za-z][\w-]*)/g)) {
      const value = `.${match[1]}`
      if (!FILE_EXTENSIONS.has(match[1].toLowerCase())) tokens.push({ value, selector: true })
    }
    for (const token of tokens) {
      const pattern = token.selector
        ? new RegExp(`(?<![\\w-])${escapeRegExp(token.value)}(?![\\w-])`)
        : new RegExp(escapeRegExp(token.value))
      const hit = lines.findIndex((line) => pattern.test(line))
      if (hit < 0) continue
      const key = `${token.value}::${hit}`
      if (seen.has(key)) continue
      seen.add(key)
      issues.push({
        code: 'knowledge-forbidden',
        severity: 'block',
        line: hit + 1,
        message: `大纲使用了知识库「明确不存在」的 ${token.value}（依据：${knowledgeLine.trim().slice(0, 120)}）`,
      })
    }
  }
}

function evidenceTextsOf(context) {
  return [
    ...snapshotTexts(context.snapshot),
    ...appContractTexts(context.appContract),
    ...(Array.isArray(context.extraTexts) ? context.extraTexts : []),
  ]
}

function checkValidationCopy(lines, context, issues) {
  const texts = evidenceTextsOf(context)
  const concrete = [
    ...new Set(texts.filter((item) => /[\u4e00-\u9fa5A-Za-z0-9]{1,12}不能为空/.test(item))),
  ]
  lines.forEach((line, index) => {
    if (!/(必填|校验|错误|提示|不能为空)/.test(line)) return
    for (const match of line.matchAll(
      /(?<![\w\u4e00-\u9fa5\\])\/([^/\n`；。]{1,80})\/[gimsuy]*(?![\w\u4e00-\u9fa5])/g,
    )) {
      const body = match[1]
      if (!/(请输入|请选择)/.test(body)) continue
      if (!/(必填|校验|错误|提示|不能为空)/.test(line)) continue
      let matchedConcrete = concrete
      try {
        const regex = new RegExp(body)
        matchedConcrete = concrete.filter((item) => regex.test(item))
      } catch {
        matchedConcrete = []
      }
      const evidence =
        concrete.length > 0 && matchedConcrete.length === 0
          ? `；证据中的真实校验文案是 ${concrete
              .slice(0, 2)
              .map((item) => `「${item}」`)
              .join('、')}，该正则匹配不到`
          : ''
      issues.push({
        code: 'placeholder-copy-in-validation',
        severity: evidence ? 'block' : 'warn',
        line: index + 1,
        message: `校验提示正则 /${body}/ 依赖 placeholder 文案（请输入/请选择）兜底${evidence || '；若组件校验文案是「…不能为空」将匹配不到，请按字段断言真实校验文案'}`,
      })
    }
  })
}

function parseConstraints(lines, context) {
  const constraints = []
  const add = (field, maxLength, source) => {
    const limit = Number(maxLength)
    if (!Number.isFinite(limit) || limit <= 0) return
    constraints.push({ field: text(field), maxLength: Math.round(limit), source })
  }
  // 证据侧：app-contract 可选 constraints（mom-cli 侧扩展字段），以及知识文本里的 maxlength 声明。
  for (const component of Array.isArray(context.appContract?.components)
    ? context.appContract.components
    : []) {
    for (const item of Array.isArray(component?.constraints) ? component.constraints : []) {
      add(
        item?.label ?? item?.field ?? item?.name ?? component?.name,
        item?.maxLength,
        'app-contract',
      )
    }
  }
  for (const line of outlineLines(context.knowledgeText)) {
    const scoped =
      /([\u4e00-\u9fa5A-Za-z0-9]{2,16})[^，。\n]{0,16}?(?:maxlength|maxLength|最大长度|字符上限)[^\d]{0,10}(\d+)/i.exec(
        line,
      )
    if (scoped) {
      add(scoped[1], scoped[2], 'knowledge')
      continue
    }
    const generic = /(?:maxlength|maxLength|最大长度|字符上限)[^\d]{0,10}(\d+)/i.exec(line)
    if (generic) add('', generic[1], 'knowledge')
  }
  // 大纲自身声明的 maxlength。
  const joined = lines.join('\n')
  for (const match of joined.matchAll(
    /([\u4e00-\u9fa5A-Za-z0-9]{2,16})(?:输入框|文本框|字段)?[^\n]{0,8}?`?maxlength`?\s*(?:为|[:=])?\s*`?(\d+)/gi,
  )) {
    add(match[1].replace(/(?:输入框|文本框|字段)$/, ''), match[2], 'outline')
  }
  return constraints
}

function sameField(left, right) {
  const a = text(left).replace(/(?:输入框|文本框|字段)$/, '')
  const b = text(right).replace(/(?:输入框|文本框|字段)$/, '')
  if (!a || !b) return false
  return a === b || a.includes(b) || b.includes(a)
}

function checkMaxlengthOverflow(lines, context, issues) {
  const constraints = parseConstraints(lines, context)
  lines.forEach((line, index) => {
    const typed = /([\u4e00-\u9fa5A-Za-z0-9]{0,10})(?:输入|填入|填写)\s*`?(\d+)`?\s*个/.exec(line)
    if (!typed) return
    const field = text(typed[1]).replace(/^(?:在|将|把)/, '')
    const typedLength = Number(typed[2])
    const messageLimit = /不能超过\s*`?(\d+)`?\s*个?字符/.exec(line)
    // 大纲明确断言“值被截断/长度不超过”时与 maxlength 一致，不是不可达的超长提示。
    const truncationAware = /(?:长度不超过|值长度|不产生超长|受\s*`?maxlength`?\s*限制)/i.test(line)
    if (truncationAware && !messageLimit) return
    const mentionsLength = /(?:长度提示|不能超过|字符上限)/.test(line)
    if (!messageLimit && !mentionsLength) return
    const limit = messageLimit ? Number(messageLimit[1]) : null
    const matched = constraints.filter((item) => sameField(item.field, field))
    const constraint =
      (limit !== null
        ? matched.find((item) => item.maxLength === limit)
        : matched.find((item) => typedLength > item.maxLength)) ||
      (limit !== null ? null : constraints.find((item) => typedLength > item.maxLength))
    const effectiveLimit = limit ?? constraint?.maxLength ?? null
    if (effectiveLimit === null || typedLength <= effectiveLimit) return
    const confirmed = Boolean(constraint) || /maxlength|字符上限/i.test(line)
    issues.push({
      code: 'maxlength-overflow-assertion',
      severity: confirmed ? 'block' : 'warn',
      line: index + 1,
      message: `「${field || '字段'}」输入 ${typedLength} 个字符并断言超长提示（上限 ${effectiveLimit} 字符）；若输入框设置了 maxlength=${effectiveLimit}，越界字符会被截断、该提示不可达${
        confirmed ? '' : '，请与源码/快照确认 maxlength'
      }`,
    })
  })
}

function checkDefaultSortFirstClick(lines, issues) {
  lines.forEach((line, index) => {
    if (!/(初始|默认)/.test(line)) return
    const named = /按\s*「?([\u4e00-\u9fa5A-Za-z0-9_]+)」?\s*(降序|升序)/.exec(line)
    const field = /sortField=([A-Za-z0-9_]+)/.exec(line)?.[1] || ''
    const direction =
      /sortDirection=(ASC|DESC)/.exec(line)?.[1] ||
      (named ? (named[2] === '降序' ? 'DESC' : 'ASC') : '')
    const label = named?.[1] || ''
    if (!direction || (!label && !field)) return
    const opposite = direction === 'DESC' ? 'ASC' : 'DESC'
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const candidate = lines[cursor]
      if (!/点击/.test(candidate)) continue
      const clicksLabel = label && candidate.includes(`「${label}」`)
      const clicksField = field && candidate.includes(`sortField=${field}`)
      if (!clicksLabel && !clicksField) continue
      const asserted =
        /sortDirection=(ASC|DESC)/.exec(candidate)?.[1] ||
        (/降序/.test(candidate) ? 'DESC' : /升序/.test(candidate) ? 'ASC' : '')
      if (asserted !== direction) break
      const togglesLater = lines
        .slice(cursor + 1, cursor + 4)
        .some(
          (next) =>
            /点击/.test(next) &&
            ((label && next.includes(`「${label}」`)) ||
              (field && next.includes(`sortField=${field}`))) &&
            new RegExp(`sortDirection=${opposite}|${opposite === 'ASC' ? '升序' : '降序'}`).test(
              next,
            ),
        )
      if (togglesLater) {
        issues.push({
          code: 'default-sort-first-click',
          severity: 'warn',
          line: cursor + 1,
          message: `默认已按 ${label || field} ${direction === 'DESC' ? '降序' : '升序'}，首次点击该表头却仍断言 ${asserted}，下一步再点才切 ${opposite}；请与产品实现/PRD 核对默认字段首点方向`,
        })
      }
      break
    }
  })
}

/** 纯函数：只用传入的证据校验大纲，方便单元测试与回归。 */
export function validateOutline({
  content = '',
  snapshot = null,
  knowledgeText = '',
  appContract = null,
  extraTexts = [],
} = {}) {
  const lines = outlineLines(content)
  const snapshotClasses = snapshotClassesOf(snapshot)
  const knownClasses = new Set([...snapshotClasses, ...appContractClassesOf(appContract)])
  const context = {
    snapshot,
    snapshotClasses,
    knownClasses,
    knowledgeText: String(knowledgeText ?? ''),
    appContract,
    extraTexts: Array.isArray(extraTexts) ? extraTexts : [],
  }
  const issues = []
  checkWeareintVeClasses(lines, context, issues)
  checkSnapshotFamilyMismatch(lines, context, issues)
  checkLegacyAntdVersion(lines, context, issues)
  checkKnowledgeForbidden(lines, context, issues)
  checkValidationCopy(lines, context, issues)
  checkMaxlengthOverflow(lines, context, issues)
  checkDefaultSortFirstClick(lines, issues)
  issues.sort((a, b) => (a.line || 0) - (b.line || 0) || a.code.localeCompare(b.code))
  return {
    issues,
    blocked: issues.some((issue) => issue.severity === 'block'),
  }
}

/** 告警字符串形态：与 CLI 的 `warnings` 数组同一协议，面板可直接展示。 */
export function outlineIssueMessages(issues) {
  return (Array.isArray(issues) ? issues : []).map(
    (issue) => `line ${issue.line ?? '-'} [${issue.code}] ${issue.message}`,
  )
}

function safeReadJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function snapshotMatchesRoute(snapshot, route) {
  const wanted = text(route).replace(/^#/, '')
  if (!wanted) return false
  return String(snapshot?.url ?? '').includes(wanted)
}

/**
 * 读插件侧可得的证据：
 * - `stateKey` 对应的 `key-<sha256前16>.snapshot.json`（没有就按 route 在 runs 目录里找最新的匹配快照）；
 * - `knowledgePath`：`.json` 当 app-contract，`.md`/`.txt` 当领域知识文本。
 */
export function loadOutlineEvidence({
  content = '',
  route = '',
  stateKey = '',
  workspaceDir = '',
  outputRoot = '',
  knowledgePath = '',
} = {}) {
  let snapshot = null
  const runsDirs = [workspaceDir, outputRoot]
    .map((dir) => text(dir))
    .filter(Boolean)
    .map((dir) => path.join(dir, 'runs'))
  const stateRoute = text(route) || (String(content).match(/#\/[\w/-]+/) || [])[0] || ''
  if (text(stateKey)) {
    const hash = createHash('sha256').update(text(stateKey)).digest('hex').slice(0, 16)
    for (const dir of runsDirs) {
      const stateFile = path.join(dir, `key-${hash}.json`)
      const state = fs.existsSync(stateFile) ? safeReadJson(stateFile) : null
      const snapshotPath = text(state?.snapshotPath)
      if (snapshotPath && fs.existsSync(snapshotPath)) {
        snapshot = safeReadJson(snapshotPath)
      }
      const direct = path.join(dir, `key-${hash}.snapshot.json`)
      if (!snapshot && fs.existsSync(direct)) snapshot = safeReadJson(direct)
      if (snapshot) break
    }
  }
  if (!snapshot) {
    const candidates = []
    for (const dir of runsDirs) {
      if (!fs.existsSync(dir)) continue
      let entries = []
      try {
        entries = fs.readdirSync(dir)
      } catch {
        continue
      }
      for (const name of entries) {
        if (!name.endsWith('.snapshot.json')) continue
        const parsed = safeReadJson(path.join(dir, name))
        if (!parsed || typeof parsed !== 'object') continue
        if (!snapshotMatchesRoute(parsed, stateRoute)) continue
        candidates.push(parsed)
      }
    }
    candidates.sort((a, b) => String(b.capturedAt || '').localeCompare(String(a.capturedAt || '')))
    snapshot = candidates[0] || null
  }

  let knowledgeText = ''
  let appContract = null
  const knowledge = text(knowledgePath)
  if (knowledge && fs.existsSync(knowledge)) {
    if (/\.json$/i.test(knowledge)) {
      const parsed = safeReadJson(knowledge)
      if (parsed && Array.isArray(parsed.components)) appContract = parsed
    } else {
      try {
        knowledgeText = fs.readFileSync(knowledge, 'utf8')
      } catch {
        knowledgeText = ''
      }
    }
  }
  return { snapshot, knowledgeText, appContract }
}

export function validateOutlineWithEvidence({
  content = '',
  route = '',
  stateKey = '',
  workspaceDir = '',
  outputRoot = '',
  knowledgePath = '',
  snapshot = null,
  knowledgeText = '',
  appContract = null,
  extraTexts = [],
} = {}) {
  const loaded = loadOutlineEvidence({
    content,
    route,
    stateKey,
    workspaceDir,
    outputRoot,
    knowledgePath,
  })
  const result = validateOutline({
    content,
    snapshot: snapshot ?? loaded.snapshot,
    knowledgeText: knowledgeText || loaded.knowledgeText,
    appContract: appContract ?? loaded.appContract,
    extraTexts,
  })
  return {
    ...result,
    warnings: outlineIssueMessages(result.issues),
    evidence: {
      snapshot: Boolean(snapshot ?? loaded.snapshot),
      knowledge: Boolean(knowledgeText || loaded.knowledgeText),
      appContract: Boolean(appContract ?? loaded.appContract),
    },
  }
}
