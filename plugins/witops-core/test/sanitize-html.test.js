import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

/** 面板脚本是经典脚本（无 ESM），用 vm 加载同一份文件，保证测的是运行中的实现。 */
function loadSanitize() {
  const source = fs.readFileSync(new URL('../panel/sanitize-html.js', import.meta.url), 'utf8')
  const sandbox = { window: {} }
  vm.runInNewContext(source, sandbox)
  return sandbox.window.WitopsSanitize
}

const sanitize = loadSanitize()

/** vm 里返回的数组属于另一个 realm，先转成本 realm 的普通对象再断言。 */
function parse(html) {
  return JSON.parse(JSON.stringify(sanitize.parseSafeHtml(html)))
}

function flattenText(nodes) {
  return nodes
    .map((node) => (node.type === 'text' ? node.value : flattenText(node.children || [])))
    .join('')
}

function tags(nodes, output = []) {
  for (const node of nodes) {
    if (node.type !== 'element') continue
    output.push(node.tag)
    tags(node.children || [], output)
  }
  return output
}

function findTag(nodes, tag) {
  for (const node of nodes) {
    if (node.type !== 'element') continue
    if (node.tag === tag) return node
    const hit = findTag(node.children || [], tag)
    if (hit) return hit
  }
  return null
}

test('保留平台描述里的标题、列表、表格、代码块与链接', () => {
  const tree = parse(
    [
      '<h2>背景</h2>',
      '<p>需要<strong>重构</strong>，参考<a href="https://example.test/doc?q=1&amp;b=2">文档</a>。</p>',
      '<ul><li>第一项</li></ul>',
      '<table><tr><th>字段</th><th>说明</th></tr><tr><td>a</td><td>b</td></tr></table>',
      '<pre><code class="language-js">npm test</code></pre>',
      '<p>结束&nbsp;行<br>换行</p>',
    ].join(''),
  )
  assert.deepEqual(tags(tree), [
    'h2',
    'p',
    'strong',
    'a',
    'ul',
    'li',
    'table',
    'tr',
    'th',
    'th',
    'tr',
    'td',
    'td',
    'pre',
    'code',
    'p',
    'br',
  ])
  const link = findTag(tree, 'a')
  assert.deepEqual(link.attrs, [['href', 'https://example.test/doc?q=1&b=2']])
  const code = findTag(tree, 'code')
  assert.deepEqual(code.attrs, [['class', 'language-js']])
  assert.match(flattenText(tree), /结束\u00a0行换行/)
})

test('剥离脚本、样式、内嵌框架与事件属性', () => {
  const tree = parse(
    [
      '<p onclick="steal()">安全</p>',
      '<script>alert(1)</script>',
      '<style>body{display:none}</style>',
      '<iframe src="https://evil.test"></iframe>',
      '<img src="https://ok.test/a.png" onerror="alert(1)">',
      '<a href="javascript:alert(1)" onmouseover="x()">点击</a>',
      '<div style="color:red">样式属性</div>',
    ].join(''),
  )
  const serialized = JSON.stringify(tree)
  assert.doesNotMatch(serialized, /script|iframe|onclick|onerror|onmouseover|javascript:|style/i)
  assert.deepEqual(tags(tree), ['p', 'img', 'a', 'div'])
  assert.equal(flattenText(tree), '安全点击样式属性')
})

test('危险 URL 丢弃属性，站内锚点与相对路径保留', () => {
  assert.equal(sanitize.safeUrl('javascript:alert(1)', 'link'), '')
  assert.equal(sanitize.safeUrl('java\tscript:alert(1)', 'link'), '')
  assert.equal(sanitize.safeUrl('data:text/html,<b>x</b>', 'link'), '')
  assert.equal(sanitize.safeUrl('//evil.test/x', 'image'), '')
  assert.equal(sanitize.safeUrl('data:image/png;base64,AA', 'image'), '')
  assert.equal(sanitize.safeUrl('https://ok.test/a.png', 'image'), 'https://ok.test/a.png')
  assert.equal(sanitize.safeUrl('/weint-witops-web/x', 'link'), '/weint-witops-web/x')
  assert.equal(sanitize.safeUrl('#anchor', 'link'), '#anchor')
  assert.equal(sanitize.safeUrl('mailto:a@b.c', 'link'), 'mailto:a@b.c')

  const tree = parse('<img src="data:image/png;base64,AA"><a href="//evil.test">x</a>')
  assert.equal(findTag(tree, 'img'), null)
  assert.deepEqual(findTag(tree, 'a').attrs, [])
})

test('未知标签拆壳保留文本，代码块只接受 language-* 类名', () => {
  const tree = parse(
    '<custom-tag><p>保留</p></custom-tag><code class="evil">x</code><code class="language-rust">y</code>',
  )
  assert.deepEqual(tags(tree), ['p', 'code', 'code'])
  assert.equal(flattenText(tree), '保留xy')
  assert.deepEqual(findTag(tree, 'code').attrs, [])
  const codes = []
  const collect = (nodes) => {
    for (const node of nodes) {
      if (node.type !== 'element') continue
      if (node.tag === 'code') codes.push(node)
      collect(node.children || [])
    }
  }
  collect(tree)
  assert.deepEqual(codes[1].attrs, [['class', 'language-rust']])
})

test('未闭合标签按栈收尾，超长与注释不会破坏结构', () => {
  const tree = parse('<!-- 注释 --><p>第一段<strong>加粗<ul><li>项目</li></ul>')
  assert.deepEqual(tags(tree), ['p', 'strong', 'ul', 'li'])
  assert.equal(flattenText(tree), '第一段加粗项目')
  assert.equal(parse('').length, 0)
  assert.equal(sanitize.hasContent(tree), true)
  assert.equal(sanitize.hasContent([]), false)
})

test('toFragment 逐节点构造 DOM，并在外链上补 target/rel', () => {
  const created = []
  const doc = {
    createDocumentFragment() {
      return {
        type: 'fragment',
        children: [],
        appendChild(node) {
          this.children.push(node)
        },
      }
    },
    createTextNode(value) {
      return { type: 'text', value }
    },
    createElement(tag) {
      const attrs = new Map()
      const element = {
        type: 'element',
        tag,
        children: [],
        setAttribute(name, value) {
          attrs.set(name, value)
        },
        getAttribute(name) {
          return attrs.get(name) ?? null
        },
        attrs,
        appendChild(node) {
          this.children.push(node)
        },
      }
      created.push(element)
      return element
    },
  }
  const tree = parse('<p>文本<a href="https://ok.test/x">链接</a><a>无链接</a></p>')
  const fragment = sanitize.toFragment(doc, tree)
  const paragraph = fragment.children[0]
  assert.equal(paragraph.tag, 'p')
  const [link, plain] = paragraph.children.filter((node) => node.type === 'element')
  assert.equal(link.attrs.get('target'), '_blank')
  assert.equal(link.attrs.get('rel'), 'noopener noreferrer')
  assert.equal(plain.attrs.has('target'), false)
  assert.equal(plain.children[0].value, '无链接')
})
