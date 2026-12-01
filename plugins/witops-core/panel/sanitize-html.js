/**
 * 平台描述 HTML 的白名单消毒器（零依赖，经典脚本）。
 *
 * 面板跑在 sandbox iframe 里，平台描述含表格、代码块、图片与外链，不能直接 innerHTML。
 * 这里先把 HTML 解析成节点描述树（纯字符串处理，可在 Node 下单测），只保留白名单标签与
 * 白名单属性，再由 `toFragment` 逐节点 `createElement/createTextNode` 构造 DOM。
 *
 * 白名单与 `html-to-markdown.js` 覆盖的标签集合对齐；样式类属性一律丢弃，
 * 面板主题只由 `--tb-*` 令牌决定。
 */
;(function (global) {
  const ALLOWED_TAGS = new Set([
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'p',
    'br',
    'hr',
    'div',
    'section',
    'article',
    'blockquote',
    'ul',
    'ol',
    'li',
    'strong',
    'b',
    'em',
    'i',
    'u',
    's',
    'code',
    'pre',
    'a',
    'img',
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'th',
    'td',
    'caption',
    'colgroup',
    'col',
    'span',
  ])

  /** 连同内容一起丢弃：脚本、样式、嵌入式框架与可执行容器。 */
  const DROP_WITH_CONTENT = new Set([
    'script',
    'style',
    'iframe',
    'object',
    'embed',
    'noscript',
    'template',
    'svg',
    'math',
    'form',
    'textarea',
    'xmp',
    'title',
    'meta',
    'link',
  ])

  const VOID_TAGS = new Set(['br', 'hr', 'img', 'col'])
  const SELF_CLOSING = new Set([...VOID_TAGS])

  const ALLOWED_ATTRS = {
    a: ['href', 'title'],
    img: ['src', 'alt', 'title', 'width', 'height'],
    td: ['colspan', 'rowspan'],
    th: ['colspan', 'rowspan'],
    col: ['width'],
    ol: ['start'],
    code: ['class'],
  }

  const NUMERIC_ATTRS = new Set(['colspan', 'rowspan', 'start', 'width', 'height'])
  const MAX_DEPTH = 40
  const MAX_NODES = 20_000
  const MAX_TEXT = 400_000

  // 注释、CDATA、doctype 与普通标签；属性值里的 `>` 由引号分组兜住。
  const TAG_PATTERN =
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g
  const ATTR_PATTERN = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>`]+)))?/g
  const ENTITIES = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: '\u00a0',
    ldquo: '\u201c',
    rdquo: '\u201d',
    hellip: '\u2026',
    middot: '\u00b7',
    mdash: '\u2014',
    ndash: '\u2013',
  }

  const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/

  function decodeEntities(value) {
    return String(value ?? '').replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (raw, body) => {
      if (body[0] === '#') {
        const hex = body[1] === 'x' || body[1] === 'X'
        const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10)
        if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return raw
        try {
          return String.fromCodePoint(code)
        } catch {
          return raw
        }
      }
      const named = ENTITIES[body.toLowerCase()]
      return named === undefined ? raw : named
    })
  }

  /**
   * URL 白名单：只允许 http(s)/mailto/tel 与站内锚点、绝对路径。
   * 控制字符与空白先剔除再判协议，避免 `java\tscript:` 这类绕过。
   */
  function safeUrl(value, kind) {
    const raw = String(value ?? '').trim()
    if (!raw || CONTROL_CHARS.test(raw)) return ''
    const cleaned = raw.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase()
    const scheme = /^([a-z][a-z0-9+.-]*):/.exec(cleaned)
    if (!scheme) return /^(#|\/(?!\/)|\.\/)/.test(cleaned) ? raw : ''
    const name = scheme[1]
    if (kind === 'image') return name === 'http' || name === 'https' ? raw : ''
    return name === 'http' || name === 'https' || name === 'mailto' || name === 'tel' ? raw : ''
  }

  function sanitizeAttrs(tag, attrText) {
    const allowed = ALLOWED_ATTRS[tag]
    if (!allowed || !attrText) return []
    const attrs = []
    ATTR_PATTERN.lastIndex = 0
    let match
    while ((match = ATTR_PATTERN.exec(attrText))) {
      const name = String(match[1] || '')
        .toLowerCase()
        .replace(/\/+$/, '')
      if (!name || !allowed.includes(name)) continue
      const value = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '').trim()
      if (!value || value.length > 2048) continue
      if (name === 'href') {
        const href = safeUrl(value, 'link')
        if (!href) continue
        attrs.push(['href', href])
        continue
      }
      if (name === 'src') {
        const src = safeUrl(value, 'image')
        if (!src) continue
        attrs.push(['src', src])
        continue
      }
      if (name === 'class') {
        if (tag !== 'code' || !/^language-[a-z0-9+#-]+$/i.test(value)) continue
        attrs.push(['class', value.toLowerCase()])
        continue
      }
      if (NUMERIC_ATTRS.has(name)) {
        if (!/^\d{1,4}$/.test(value)) continue
        attrs.push([name, value])
        continue
      }
      attrs.push([name, value])
    }
    return attrs
  }

  function findClosing(source, name, from) {
    const pattern = new RegExp(`</${name}\\s*>`, 'ig')
    pattern.lastIndex = from
    const hit = pattern.exec(source)
    return hit ? hit.index + hit[0].length : source.length
  }

  /**
   * HTML → 节点描述树。
   * 返回数组：`{ type: 'text', value }` 或 `{ type: 'element', tag, attrs, children }`。
   */
  function parseSafeHtml(html) {
    const source = String(html ?? '').slice(0, MAX_TEXT)
    const root = { type: 'root', children: [] }
    const stack = [root]
    let pendingStart = 0
    let nodes = 0

    function current() {
      return stack[stack.length - 1]
    }

    function appendText(value) {
      if (!value || nodes >= MAX_NODES) return
      const decoded = decodeEntities(value)
      if (!decoded) return
      const parent = current()
      const last = parent.children[parent.children.length - 1]
      if (last && last.type === 'text') last.value += decoded
      else parent.children.push({ type: 'text', value: decoded })
      nodes += 1
    }

    function closeTag(name) {
      for (let index = stack.length - 1; index > 0; index -= 1) {
        if (stack[index].tag === name) {
          stack.length = index
          return
        }
      }
    }

    TAG_PATTERN.lastIndex = 0
    let match
    while ((match = TAG_PATTERN.exec(source))) {
      appendText(source.slice(pendingStart, match.index))
      pendingStart = TAG_PATTERN.lastIndex
      const closing = match[1]
      const opening = match[2]
      if (!closing && !opening) continue
      if (closing) {
        closeTag(closing.toLowerCase())
        continue
      }
      const tag = opening.toLowerCase()
      const attrText = match[3] || ''
      if (DROP_WITH_CONTENT.has(tag)) {
        const end = findClosing(source, tag, TAG_PATTERN.lastIndex)
        TAG_PATTERN.lastIndex = end
        pendingStart = end
        continue
      }
      if (!ALLOWED_TAGS.has(tag)) continue // 未知标签拆壳，子节点挂到当前父级
      const attrs = sanitizeAttrs(tag, attrText.replace(/\/\s*$/, ''))
      // 图片必须有可用 src，否则整节点丢弃（避免空占位图）。
      if (tag === 'img' && !attrs.some(([name]) => name === 'src')) continue
      const selfClosing = SELF_CLOSING.has(tag) || /\/\s*$/.test(attrText)
      const element = {
        type: 'element',
        tag,
        attrs,
        children: [],
      }
      if (stack.length >= MAX_DEPTH) continue // 过深继承父级，避免无限嵌套
      current().children.push(element)
      nodes += 1
      if (!selfClosing) stack.push(element)
    }
    appendText(source.slice(pendingStart))
    return root.children
  }

  /** 节点描述树 → DocumentFragment；逐节点构造，不使用 innerHTML。 */
  function toFragment(doc, nodes) {
    const fragment = doc.createDocumentFragment()
    appendNodes(doc, fragment, nodes || [])
    return fragment
  }

  function appendNodes(doc, parent, nodes) {
    for (const node of nodes) {
      if (!node) continue
      if (node.type === 'text') {
        parent.appendChild(doc.createTextNode(node.value))
        continue
      }
      if (node.type !== 'element') continue
      let element
      try {
        element = doc.createElement(node.tag)
      } catch {
        continue
      }
      for (const [name, value] of node.attrs || []) {
        try {
          element.setAttribute(name, value)
        } catch {
          // 非法属性名直接跳过，不影响其余节点。
        }
      }
      if (node.tag === 'a' && element.getAttribute('href')) {
        element.setAttribute('target', '_blank')
        element.setAttribute('rel', 'noopener noreferrer')
      }
      appendNodes(doc, element, node.children)
      parent.appendChild(element)
    }
  }

  function hasContent(nodes) {
    return Array.isArray(nodes) && nodes.length > 0
  }

  global.WitopsSanitize = {
    ALLOWED_TAGS,
    parseSafeHtml,
    toFragment,
    hasContent,
    safeUrl,
    decodeEntities,
  }
})(typeof window === 'undefined' ? globalThis : window)
