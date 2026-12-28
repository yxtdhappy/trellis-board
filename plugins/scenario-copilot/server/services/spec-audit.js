/**
 * 生成 spec 源码静态校验：把 Generator 反复踩过的四类缺陷在落盘后立刻标出来，
 * 避免「生成 37 个 spec 再人肉排查 6 轮」。
 *
 * 规则（均可读、可定位到文件）：
 *  1. `filter-scope`                `filter({ has: <带根 locator> })` —— `has` 的 inner locator
 *                                  是相对外层候选元素查询的，拿已作用域的 locator（如 dialog）当
 *                                  inner 会在表单项内部再找弹窗，永远匹配不到。
 *  2. `static-unique-literal`       用固定字面量构造唯一性字段（`'a'.repeat(101)`、跨 spec 重复
 *                                  的 `E2E_`/`AUTO_` 测试数据字面量），重复运行会撞唯一校验。
 *  3. `no-cleanup-hook`             产出数据的 spec 没有清理钩子（无 finally / 无 delete / 无
 *                                  afterEach），会污染共享环境。
 *  4. `row-text-snapshot`           对表格整行取 `textContent` 做快照断言，会把异步渲染的
 *                                  操作列也拿去比对，出现随机失败。
 */

const RULE_MESSAGES = {
  'filter-scope':
    'filter({ has: <locator> }) 的 inner 必须用 page 根的 locator（如 page.locator(...)）；用已作用域的 locator 会在候选元素内部再找根节点，永远匹配不到',
  'static-unique-literal':
    '唯一性字段用了固定字面量（repeat / 无时间戳），重复运行会撞唯一校验，请拼接 Date.now() 等唯一后缀',
  'no-cleanup-hook':
    '用例会写入数据但没有清理钩子（finally / delete / afterEach），会污染共享环境',
  'row-text-snapshot':
    '对表格整行取 textContent 做快照断言，操作列是异步渲染的，会导致随机失败；请只比对数据列',
}

function lineOf(source, index) {
  return source.slice(0, index).split('\n').length
}

function snippetAround(source, index, radius = 60) {
  const from = Math.max(0, index - radius)
  const to = Math.min(source.length, index + radius)
  return source.slice(from, to).replace(/\s+/g, ' ').trim().slice(0, 160)
}

/** 剥离注释内容但保留换行符与字符串字面量，避免 JSDoc 示例误触发静态规则且保持行号精确。 */
function stripComments(source) {
  const s = String(source ?? '')
  let out = ''
  let i = 0
  let quote = ''
  while (i < s.length) {
    const ch = s[i]
    const next = s[i + 1]
    if (quote) {
      out += ch
      if (ch === '\\' && i + 1 < s.length) {
        out += s[i + 1]
        i += 2
        continue
      }
      if (ch === quote) quote = ''
      i += 1
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      out += ch
      i += 1
      continue
    }
    if (ch === '/' && next === '/') {
      out += '  '
      i += 2
      while (i < s.length && s[i] !== '\n') {
        out += ' '
        i += 1
      }
      continue
    }
    if (ch === '/' && next === '*') {
      out += '  '
      i += 2
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) {
        out += s[i] === '\n' ? '\n' : ' '
        i += 1
      }
      if (i < s.length) {
        out += '  '
        i += 2
      }
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function lineBounds(source, index) {
  const start = source.lastIndexOf('\n', index) + 1
  const rawEnd = source.indexOf('\n', index)
  return { start, end: rawEnd < 0 ? source.length : rawEnd }
}

function hasDynamicRepeatContext(source, index, length) {
  const { start, end } = lineBounds(source, index)
  const before = source.slice(start, index)
  const after = source.slice(index + length, end)
  const concatBefore = /[A-Za-z0-9_$)\]]\s*\+\s*$/.test(before) && !/['"`]\s*\+\s*$/.test(before)
  const concatAfter = /^\s*\+\s*(?:[A-Za-z_$]|`)/.test(after)
  if (concatBefore || concatAfter) return true
  const interpStart = before.lastIndexOf('${')
  if (interpStart >= 0 && !before.slice(interpStart).includes('}')) {
    const beforeInterp = before.slice(0, interpStart)
    if (/\$\{/.test(beforeInterp) || /\$\{/.test(after)) return true
  }
  return false
}

const MUTATING_ENDPOINT_RE =
  /['"`][^'"`\n]*\/[a-z][a-z0-9_-]*\/(?:save|create|add|update|edit|delete|remove|enable|disable|toggle|publish|online|offline|restore|reset|bind|unbind|revoke|grant)\b[^'"`\n]*['"`]/
const READONLY_POST_URL_RE =
  /\/(?:page|list|query|search|detail|document|tree|overview|stat|trend|login|auth|debug|test|validate|format|preview|export)\b/i
const MUTATING_REQUEST_RE = /\brequest\.(put|patch|delete)\s*\(/i
const MUTATING_BUTTON_RE =
  /(?:确认保存|确定保存|确认删除|确认启用|确认禁用|确认下线|确认上线|确认恢复|提交保存)/
const TEMP_DATA_FILL_RE = /\.fill\(\s*['"`](?:AUTO_|E2E_TMP_|E2E_AC\d+_)/i
const CLEANUP_HOOK_RE =
  /\bfinally\b|\bafterEach\b|\bafterAll\b|\bcleanup[A-Za-z0-9_]*\s*\(|\brestore[A-Za-z0-9_]*\s*\(|\breset[A-Za-z0-9_]*\s*\(/i
const SEARCH_INPUT_LINE_RE = /search|query|filter|keyword|搜索|查询|关键字|输入[^\n]*名称/i

function isMutatingPostCall(source) {
  const postRe = /\brequest\.post\s*\(\s*(['"`])([^'"`\n]+)\1/gi
  let m = postRe.exec(source)
  while (m) {
    if (!READONLY_POST_URL_RE.test(m[2])) return true
    m = postRe.exec(source)
  }
  return false
}

function finding(file, source, index, rule, detail = '') {
  const base = RULE_MESSAGES[rule] || ''
  return {
    file,
    rule,
    line: lineOf(source, index),
    message: detail ? `${base}（${detail}）` : base,
    snippet: snippetAround(source, index),
  }
}

/** 单文件规则（1/2a/3/4），返回命中列表。 */
export function auditSpecSource(source, { file = '' } = {}) {
  const value = String(source ?? '')
  const stripped = stripComments(value)
  const findings = []

  // 1) filter({ has: dialog.locator(...) }) —— 只看 has 参数里以 `<ident>.locator` 开头的写法，
  //    且接收者不是 page（page 是根，合法）。
  const filterRe = /filter\s*\(\s*\{[^}]*\bhas\s*:\s*([A-Za-z_$][\w$]*)\s*\.\s*locator\b/g
  let m = filterRe.exec(stripped)
  while (m) {
    if (m[1] !== 'page') {
      findings.push(finding(file, value, m.index, 'filter-scope', `内层 locator 接收者是 ${m[1]}`))
    }
    m = filterRe.exec(stripped)
  }

  // 2a) 字面量 repeat 构造输入值：'a'.repeat(101) / "B".repeat(201)；已拼接动态前缀/时间戳的不误报
  const repeatRe = /(['"`])(?:[^'"`])\1\s*\.repeat\s*\(\s*\d+\s*\)/g
  m = repeatRe.exec(stripped)
  while (m) {
    if (!hasDynamicRepeatContext(stripped, m.index, m[0].length)) {
      findings.push(finding(file, value, m.index, 'static-unique-literal', '字面量 repeat 构造输入'))
    }
    m = repeatRe.exec(stripped)
  }

  // 3) 写入数据却没有清理钩子（不再硬编码单模块 URL，覆盖通用写请求、确认保存按钮与临时前缀写入）
  const writes =
    MUTATING_ENDPOINT_RE.test(stripped) ||
    MUTATING_REQUEST_RE.test(stripped) ||
    isMutatingPostCall(stripped) ||
    MUTATING_BUTTON_RE.test(stripped) ||
    TEMP_DATA_FILL_RE.test(stripped)
  const hasCleanup = CLEANUP_HOOK_RE.test(stripped)
  if (writes && !hasCleanup) {
    findings.push(
      finding(file, value, 0, 'no-cleanup-hook', '未找到 finally / afterEach / cleanup 清理'),
    )
  }

  // 4) 整行 textContent 快照断言
  const rowRe = /\btr\.textContent\b|\btr\.innerText\b|trs\s*\.\s*map\s*\(\s*\(?[A-Za-z_$]*\)?\s*=>\s*\(?\s*tr\.textContent/g
  m = rowRe.exec(stripped)
  while (m) {
    findings.push(finding(file, value, m.index, 'row-text-snapshot'))
    m = rowRe.exec(stripped)
  }

  return findings
}

/**
 * 跨文件规则（2b）：同一个测试数据字面量（E2E_/AUTO_ 前缀的 fill 值）出现在 2 个以上 spec 里，
 * 说明这些用例在争用同一份唯一键，重复运行必然撞唯一校验。
 * 只读搜索框过滤（search/query/filter/keyword/搜索/查询）与显式声明的 sharedSeeds 不算争用。
 */
export function auditSpecSet(sources = [], { sharedSeeds = [] } = {}) {
  const seedSet = new Set(
    (Array.isArray(sharedSeeds) ? sharedSeeds : []).map((s) => String(s || '').trim()).filter(Boolean),
  )
  const findings = []
  const seen = new Map() // literal -> Set(file)
  for (const item of sources) {
    const file = String(item?.file || '')
    const stripped = stripComments(String(item?.source || ''))
    const fillRe = /\.fill\(\s*['"`]((?:E2E|AUTO)_[A-Za-z0-9_]+)['"`]/gi
    let m = fillRe.exec(stripped)
    while (m) {
      const literal = m[1]
      if (!seedSet.has(literal)) {
        const { start, end } = lineBounds(stripped, m.index)
        const lineText = stripped.slice(start, end)
        if (!SEARCH_INPUT_LINE_RE.test(lineText)) {
          if (!seen.has(literal)) seen.set(literal, new Set())
          seen.get(literal).add(file)
        }
      }
      m = fillRe.exec(stripped)
    }
  }
  for (const [literal, files] of seen) {
    if (files.size < 2) continue
    findings.push({
      file: [...files].join(', '),
      rule: 'static-unique-literal',
      line: 0,
      message: `${RULE_MESSAGES['static-unique-literal']}（跨 ${files.size} 个 spec 共用字面量 ${literal}）`,
      snippet: literal,
    })
  }
  return findings
}

/** 对一组 spec 源码跑全部规则（单文件 + 跨文件）。 */
export function auditSpecSources(sources = [], options = {}) {
  const list = (Array.isArray(sources) ? sources : [])
    .map((item) => ({
      file: String(item?.file || ''),
      source: String(item?.source || ''),
    }))
    .filter((item) => item.source)
  const findings = []
  for (const item of list) findings.push(...auditSpecSource(item.source, { file: item.file }))
  findings.push(...auditSpecSet(list, options))
  return findings
}

/** 把 findings 压成一行摘要（写进 run.quality.reasons / 日志）。 */
export function summarizeSpecAudit(findings = []) {
  const list = Array.isArray(findings) ? findings : []
  if (!list.length) return ''
  const byRule = new Map()
  for (const item of list) {
    const rule = String(item.rule || 'unknown')
    if (!byRule.has(rule)) byRule.set(rule, [])
    byRule.get(rule).push(item)
  }
  const parts = []
  for (const [rule, items] of byRule) {
    const first = items[0]
    const file = String(first.file || '').split(',')[0].trim()
    const where = file ? `${file}${first.line ? `:${first.line}` : ''}` : ''
    parts.push(`${rule}×${items.length}${where ? `（${where}）` : ''}`)
  }
  return `spec 静态校验命中 ${list.length} 条：${parts.join('；')}`
}
