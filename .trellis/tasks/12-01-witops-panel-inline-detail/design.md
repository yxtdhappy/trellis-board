# 设计：witops-core 面板内联渲染工作项详情

## 1. 现状与边界

| 关注点 | 现状位置 |
| --- | --- |
| 面板页面 | `plugins/witops-core/panel/index.html`（列头「需求」`:113`）、`panel/app.js`、`panel/app.css` |
| 面板模式 | `plugins/witops-core/index.js:163 teamMode = ctx.mode === 'team'`；`packages/server/plugins/sdk.js:410` 默认 `standalone`；4517 宿主 `packages/desktop/plugin-host/host.mjs` 不传 mode → 4401/4403 用 `index.html` |
| 外跳链接 | `panel/app.js:296-320 storyCell()`；`index.js:339-345 itemLink()` |
| 平台详情 | `plugins/witops-core/witops-client.js:242-266`（`nodeTaskDetail` / `story` / `detail` / `childTask` / `workHours`）；`dispatch.js:474-505 fetchDetail()` 已实现回退链 |
| 会话 | `plugins/witops-core/auth.js:110-150`（`ensureToken` / `authorized`） |
| 详情先例 | `plugins/witops-workbench/panel/index.html:353-373` + `panel/app.js:1181-1212`（同款 `<dialog>` + 子任务表 + 外跳兜底） |
| 弹窗宽度先例 | `plugins/witops-core/panel/app.css:404-407`（`#preview-dialog .tb-dialog { width: min(1100px, …) }`），共享默认 `min(440px, …)` 在 `packages/server/plugin-ui/v1/ui.css:243-251` |

改动只在 `plugins/witops-core/` 内新增/小改文件，不动 `packages/`。

## 2. 接口契约

### `GET /item-detail?type=<0|2|3|4>&id=<businessId>&refresh=1`

- 鉴权：走到插件的 `session.authorized(token => client.xxx(t))`，复用现有会话；不新增登录。
- 成功 `200`：

```json
{
  "item": {
    "type": 3,
    "kind": "requirement",
    "kindLabel": "需求",
    "id": "3001",
    "code": "R3001",
    "title": "需求 A",
    "status": "进行中",
    "priority": "P1",
    "assignee": "alice",
    "dueDate": "2026-11-30",
    "module": "需求管理",
    "iteration": "迭代 7",
    "category": "产品设计",
    "parent": { "id": "2990", "code": "R2990", "name": "父需求" },
    "description": "<p>…</p>",
    "attachments": [{ "name": "原型.png" }],
    "url": "https://…/#/web/commonDetail/nodeTaskDetail/3/3001"
  },
  "children": [{ "id": "10004", "code": "T10004", "title": "子任务", "status": "进行中", "assignee": "bob" }],
  "worklog": { "totalHours": 12, "entries": [] },
  "source": "nodeTaskDetail",
  "fetchedAt": "2026-12-01T06:40:00.000Z"
}
```

- `children` 仅 `type=3` 请求 `client.childTask({ id, type: 3 })`；失败只降级为空数组并记 `childrenError`。
- `worklog` 仅在 `worklog=1`（或 `type=3/4`）时拉 `client.workHours()`；失败降级为空。
- 错误：`400`（`type` 不合法 / 缺 `id`）、`403`（平台鉴权失败或无权查看，文案区分）、`404`
  （平台任务不存在）、`502`（平台其它错误，透出平台码）。错误体沿用 `failure(error)` 的形状。

### 共用函数抽取

`plugins/witops-core/detail.js`（新增，~90 行）：

```js
export async function fetchDetail({ session, client, type, id })   // nodeTaskDetail → story/taskDetail 回退
export function normalizeDetail(type, detail)                      // 统一字段 pick（沿用 util.js pick/normalizeId）
export function detailFields(type)                                 // 附件/父级字段名差异集中在这里
```

`dispatch.js:474-505` 改为调用 `fetchDetail()`，行为（顺序、吞错规则、`detailOf` 解包）保持不变。

## 3. 数据流

```
panel/app.js 点击 → bridge.get('/item-detail?type&id')
  → plugin-host 转发 /api/plugins/witops-core/item-detail
  → index.js 路由 → session.authorized → client.nodeTaskDetail({id,type})
  → normalizeDetail() → respond(200, {item, children, worklog})
  → panel/detail.js 渲染（sanitize-html.js 处理描述）
```

失败路径：`session.authorized` 抛 `authExpired` → 现有 `authorized()` 重登一次后重试；仍失败按
`error.code/status` 映射到 403/404/502，面板显示错误与「重试」按钮。

## 4. 渲染与安全

### 消毒器 `panel/sanitize-html.js`（新增，~90 行）

- 解析：`new DOMParser().parseFromString(html, 'text/html')`，只取 `body` 子节点。
- 白名单（与 `html-to-markdown.js` 的标签集合对齐）：
  `h1–h6, p, br, hr, div, section, article, blockquote, ul, ol, li, strong, b, em, i, u, s, code, pre,
  a, img, table, thead, tbody, tfoot, tr, th, td, caption, colgroup, col, span`。
- 属性白名单：`a[href,title]`、`img[src,alt,title,width,height]`、`td/th[colspan,rowspan]`、
  `col[width]`、`code[class]`（仅 `language-*`）。其余属性一律丢弃（因此 `on*`、`style` 自动失效）。
- URL 策略：`href` 只允许 `http:`/`https:`/`mailto:`/以 `#` 开头的锚点；`img[src]` 只允许 `http:`/`https:`；
  其它（`javascript:`、`data:`、`vbscript:`）整属性丢弃。
- 外链：`a` 统一补 `target="_blank"`、`rel="noopener noreferrer"`。
- 未知标签：块级未知标签降级为 `div` 包裹其子节点，行内未知标签降级为文本，避免整段丢失。
- 返回 `DocumentFragment`；面板直接 `append` 到 `.detail-desc`，**不使用 `innerHTML` 赋值**。
- 纯文本回退：解析异常或结果为空时 `textContent = 原始字符串`。

### 弹窗

- 结构：`panel/index.html` 新增 `<dialog id="detail-dialog" class="tb-dialog">`，含标题行、元信息行、
  描述区、子任务表、附件、工时、错误行、底部按钮（`刷新` / `关闭`；不再有外跳入口）。
- 尺寸：`panel/app.css` 新增

```css
#detail-dialog .tb-dialog { width: min(920px, calc(100vw - 32px)); max-height: 86vh; }
#detail-dialog .detail-body { max-height: 62vh; overflow: auto; }
#detail-dialog .detail-desc :is(table) { display: block; overflow-x: auto; }
```

  颜色只用 `var(--tb-*)`；`<dialog>` 的模态层相对 iframe 视口，面板高度小时靠内部滚动。
- 入口：
  - `storyCell()` 的 `<a>` 保留 `href`，点击时若非「带修饰键/中键」则 `preventDefault()` 并 `openItemDetail(3, storyId)`；
  - 编号、标题渲染为可点击元素（`<button class="linklike">`），同样走 `openItemDetail(item.type, item.id)`；
  - 「操作」列保持「预览」「创建」，不再加「查看」（入口已由编号/标题/需求列承担）。
- 状态：`state.detail = { loading, error, cache: Map }`；缓存 key `${type}:${id}`，TTL 30s。
- 键盘：`Esc` 关闭由原生 `<dialog>` 提供；打开时聚焦弹窗标题（`tabindex="-1"`）。

## 5. 兼容性与降级

| 场景 | 行为 |
| --- | --- |
| 平台无 `nodeTaskDetail` | 回退 `story/detail`（type 3）或 `task/detail`，`source` 字段标明来源 |
| 插件未登录 / token 失效 | 现有 `authorized()` 重登；仍失败则弹窗显示「平台会话失效，请重新登录面板」 |
| 无权查看（403） | 显示「无权查看该工作项」+ 重新登录提示（不外跳） |
| 面板高度很小 | 弹窗 `max-height: 86vh` + 描述区内部滚动，子任务表横向滚动 |
| 平台返回字段缺失 | 统一 `pick()` 兜底，缺失字段整行不渲染，不显示 `undefined` |

回滚：删除 `/item-detail` 路由与 `panel/detail.js`，把 `storyCell()` 恢复为纯外链即可回到现状；
消毒器与 `detail.js` 抽取可独立保留。

## 6. 方案取舍

| 方案 | 保真度 | 成本 | 结论 |
| --- | --- | --- | --- |
| 纯文本（workbench 现状） | 低（丢表格/代码/图片） | 最低 | 放弃 |
| **白名单消毒 + DOM 克隆（采用）** | 高 | ~90 行 + 单测 | 采用 |
| HTML→Markdown + 渲染器 | 中 | 需新写渲染器 | 放弃 |

安全取舍：不允许 `style` 属性，避免平台样式污染面板主题；图片允许外链 http(s)，与 iframe 无 CSP 的
现状一致；不做代理下载。

## 7. 测试

- `plugins/witops-core/test/detail-routes.test.js`（新增，L3 harness）：成功、需求子任务、403、参数非法、
  回退到 `story/detail`；fixture 已有 `nodeTask/detail`（`plugins/witops-core/test/fixtures/witops-fixture.js:290`）。
- `plugins/witops-core/test/sanitize-html.test.js`（新增）：`script/onclick/javascript:` 被剥离，表格/`pre code`/
  图片/链接保留，外链属性补齐，未知标签降级。（DOM 依赖：Node 无 `DOMParser` 时把纯函数拆成
  `walk(node, create)` 便于用最小假 DOM 测试；或跳过 DOM 测试只测字符串→节点描述表。）
- 复用现有 `test/index.test.js` 的断言风格（`assert.match` 响应体）。
