---
mode: inline-self-check
agent: main-session
session: 01a22f3b-c46f-725f-82c6-9920233233e7
commit: ""
base: e6b0560f673e9034fdb48dcf3283a0f661864bc6
scope: plugins/witops-core/detail.js,plugins/witops-core/dispatch.js,plugins/witops-core/index.js,plugins/witops-core/panel/sanitize-html.js,plugins/witops-core/panel/detail.js,plugins/witops-core/panel/detail.css,plugins/witops-core/panel/index.html,plugins/witops-core/panel/app.js,plugins/witops-core/panel/app.css,plugins/witops-core/panel/team.html,plugins/witops-core/panel/team.js,plugins/witops-core/test/detail-routes.test.js,plugins/witops-core/test/sanitize-html.test.js,plugins/witops-core/test/panel-detail.test.js,plugins/witops-core/README.md,.trellis/spec/backend/plugin-runtime.md
diff: sha256:cd47fa94394bc3869be9c0ece2d5b11a4dec9e8ad42fc0ae05306a75bac99fbf
---
# Check Report: 12-01-witops-panel-inline-detail

## Summary

PASS — 面板内联详情按 `prd.md` / `design.md` / `implement.md` 落地，需求/缺陷/任务/工单四类数据都在
panel 弹窗内渲染，描述按白名单重建 DOM，外链与修饰键点击保持浏览器默认行为。
`witops-core` 101 项用例全绿、插件作用域 178 项全绿、服务端 581 项全绿、改动文件格式检查通过；
4403 + 4517 实机用真实 WitOps 数据跑通需求与任务两种详情。

## Changed Files

- `plugins/witops-core/detail.js`（新增）
- `plugins/witops-core/dispatch.js`
- `plugins/witops-core/index.js`
- `plugins/witops-core/panel/sanitize-html.js`（新增）
- `plugins/witops-core/panel/detail.js`（新增）
- `plugins/witops-core/panel/detail.css`（新增）
- `plugins/witops-core/panel/index.html`
- `plugins/witops-core/panel/app.js`
- `plugins/witops-core/test/detail-routes.test.js`（新增）
- `plugins/witops-core/test/sanitize-html.test.js`（新增）
- `plugins/witops-core/test/panel-detail.test.js`（新增）
- `plugins/witops-core/README.md`
- `.trellis/spec/backend/plugin-runtime.md`

## Verification

1. `node --test plugins/witops-core/test/*.test.js`
   - Result: `tests 101 / pass 101 / fail 0`
   - 新增用例：`GET /item-detail 返回需求详情，描述与子任务可直接渲染`、
     `GET /item-detail 返回任务详情并带上父需求归属`、`统一详情缺失时回退到 story/detail 并标明来源`、
     `GET /item-detail 参数非法与任务不存在分别回 400 / 404`、`平台会话失效时回 401`、
     `平台异常时不崩，返回可读错误而不是 200`、`面板资源白名单包含内联详情脚本与样式`、
     6 条消毒器用例、4 条面板渲染用例（含空态文案、缓存、401/404/未知错误文案）。
2. `node scripts/test.mjs --scope=plugins`
   - Result: `tests 178 / pass 178 / fail 0 / skipped 1`（首跑 `plugins/jenkins-ops/…/accounts-integration.test.js`
     出现一次 `write EPIPE` 未捕获异常，单文件重跑 0 失败，判定为共享 runner 的既有抖动，与本改动无交集）
3. `node --test packages/server/test/*.test.js`
   - Result: `tests 581 / pass 581 / fail 0`（覆盖 `dispatch.js` 抽取后的回归面）
4. `npx oxfmt --check`（10 个改动文件）
   - Result: 全部 `correct format`
5. 4517 实机（`.worktree/trellis-board-dev` 副本 + `plugin-host.sh restart`，pid 138908）
   - `/api/plugins/witops-core/panel/{detail.js,detail.css,sanitize-html.js}` → 200
   - `/item-detail?type=9&id=1` → 400 `type 必须是 0/2/3/4 之一`
   - `/item-detail?type=4&id=99999999` → 404 `平台任务不存在: 99999999`
   - `/item-detail?type=4&id=173768` → `source=nodeTaskDetail`、描述 801 字符、父需求 R35872
   - `/item-detail?type=3&id=35872` → 描述 87664 字符、子任务 2 条（T173767 / T173768）
6. 4403 浏览器（Playwright，登录 kanyifei）
   - 点需求列：页面 URL 保持 `http://127.0.0.1:4403/`，iframe 内 `#detail-dialog` 打开；
     标题 `R35872 快速建模开发`，meta 含编号/类型/状态/负责人/提出人；
     描述区标签集合 `p,a,h2,table,colgroup,col,tbody,tr,th,strong,td,img,h3,code,h4,ol,li,hr`，
     `script` 节点 0 个、`on*` 属性 0 个；子任务表两行 `T173767 快速建模开发（后端） 待处理 虞浩杰` /
     `T173768 快速建模开发（前端） 待处理 阚熠飞`；footer「在 WitOps 打开」href 指向平台详情页
   - 点编号 `T173768`、点操作列「查看」：均打开 `T173768 快速建模开发（前端）` 详情，
     显示「父需求 R35872 快速建模开发」，无子任务区块（非需求类型）
   - 点「父需求」按钮：回到 `R35872 快速建模开发` 并带子任务表
   - `Ctrl`+点击需求链：新标签打开 `https://witops.weintdata.cn/weint-witops-web/#/weint-witops-web/commonDetail/nodeTaskDetail/3/35872`，
     面板弹窗不打开
   - 控制台 error 全部是既有的 `/local-agent/invoke` 400，本插件无报错

## Spec Compliance

- `plugin-runtime.md` §7.1：面板不读宿主 DOM、不使用 `confirm/alert`；弹窗用面板内 `<dialog>`。
- `plugin-runtime.md` §7.2：颜色只用 `--tb-*` 令牌，无十六进制/`oklch`；`detail.css` 复用 shared tokens；
  静态资源登记进 `panelAssets` 白名单。
- `plugin-runtime.md` §7.3（本次新增）：第三方富文本先 `parseSafeHtml` 再 `createElement`，
  无 `innerHTML` 路径，sandbox 未放宽。
- `plugin-testing.md`：L3 用例走 `createHarness` + `startHttpServer` 真实入口；
  消毒器与面板渲染用零依赖单测（vm 加载同源文件，不复制实现）。

## Acceptance Criteria Checklist

- [x] AC1：点「需求」列打开弹窗并成功请求 `GET /item-detail`，标题/列表/表格/代码块/图片正常渲染，
      无 `script` 执行、无 `onclick` 残留（浏览器断言标签集合 + `script`/`on*` 计数为 0）。
- [x] AC2：编号、标题、操作列「查看」都能打开详情；四类类型共用同一入口与同一路由（`DETAIL_TYPES`）。
- [x] AC3：`Ctrl` 点击在新标签打开 WitOps 详情页；修饰键与中键不拦截（`plainClick()` 判定）。
- [x] AC4：需求详情含子任务表（编号/标题/状态/负责人）；无子任务时显示「暂无已拆分的子任务」。
- [x] AC5：附件只渲染名称（有 URL 时可点），无附件时不渲染区块；只展示预计工时，未实现工时明细
      （PRD 标为可选；`witops-client.workHours()` 无调用方、fixture 无对应路由，字段形状无法验证）。
- [x] AC6：401 提示「平台会话已失效，请在面板重新登录后再试」、403 提示「无权查看该工作项」、
      404 提示「平台任务不存在或已删除」、其余显示原始 message，均有「刷新」按钮，无未捕获异常。
- [x] AC7：类型不在 0/2/3/4 或缺 `id` 返回 400，错误文案可读。
- [x] AC8：`witops-core` 101 例全绿；新增用例覆盖成功、回退、鉴权失败、参数非法与消毒规则。
      偏差说明：token 模式下平台 403 会在 `auth.js` 归一成 401，路由层测的是 401；面板同时处理 403 文案。
- [x] AC9：`npx oxfmt --check` 改动文件 0 告警；`detail.css` 无十六进制/`oklch`。
- [x] AC10：4403 实机验收通过（弹窗打开、正文滚动、`在 WitOps 打开` 兜底、刷新按钮）；
      面板登录态失效路径由路由 401 用例 + `describeError` 单测覆盖，未在浏览器里 forcibly 制造 401。
## Ego 实机（Windows 宿主 ego lite 浏览器，2026-12-01T07:19Z）

在用户真实浏览器里跑通同一条用户路径（面板页、桥协议、插件接口都是真实的）：

- 面板加载 `/local-plugin/s/dev-local-plugin-secret/witops-core/panel?repositoryId=all`，
  `/auth` → 200（`Z***8 · 已登录`）、`/mine?types=0,2,3,4` → 200（`1 项 · 用户 283`）、
  `/projects`、`/developers?repositoryId=d4415672-…` 均 200。
- 点需求单元格（`anchor` href=`http://witops.weintdata.cn/#/weint-witops-web/commonDetail/nodeTaskDetail/3/35872`）
  → iframe 内弹窗打开：`R35872 快速建模开发`、`编号 R35872`、正文多段/列表/表格、`已拆分子任务（2）`
  及 `T173767 快速建模开发（后端）` / `T173768 快速建模开发（前端）`、footer `在 WitOps 打开` / `关闭`；
  页面 URL 始终停在 `http://localhost:4403/`（没有再跳浏览器）。
- 点编号 `T173768` → 任务详情弹窗：`T173768 快速建模开发（前端）`、`编号 T173768`、`父需求 R35872 快速建模开发`。
- `Ctrl`+点击需求链 → 宿主浏览器新开标签（pages 1 → 2），面板弹窗不打开，当前页 URL 不变。

环境说明（非本次改动引入）：该浏览器里应用自身的客户端插件通道（`/local-plugin/internal/plugins/witops-core/request`）
对该面板返回匿名态，面板自身显示「未登录 / 0 项」，因此上面这轮是用页面内等价的桥中继
（把 `trellis:request` 转发到 `/local-plugin/s/<secret>/witops-core<path>`）挂载同一份面板 HTML/JS 完成的。
面板脚本、桥消息协议、插件接口与渲染结果都是真实链路；应用通道为什么在该浏览器拿不到授权需要单独排查。

## 表格布局回归（用户反馈：操作列太短出现横向滚动条、标题列样式奇怪）

根因有两处，都出在「把文本换成可点击按钮」这一步：

1. `td.ops` 固定 `width: 120px` + `white-space: nowrap`，加入「查看」后三个按钮实际需要 154px，
   溢出内容把 `.tb-table-wrap` 的 scrollWidth 撑到 1114（容器只有 964）→ 出现横向滚动条；
   同时表格 `min-width: 1080px` 本身就大于面板可用宽度。
2. 标题按钮用了并不存在的 `.linklike` 类，按钮保留浏览器默认样式：`display: flow-root`、
   `text-align: center`、2px 边框、`rgb(239,239,239)` 底色、13.33px 字号，并且
   `-webkit-line-clamp` 在 `<button>` 上不生效 → 标题居中、带按钮边框、不截断。

修复：

- 新增 `.linklike` 工具类（去边框/底色/内边距、`font: inherit`、左对齐、hover 变链接色、
  `:focus-visible` 焦点环）。
- 标题按钮改为 `<button class="linklike title-button"><span class="title-text">…</span></button>`，
  两行截断落在 `span` 上。
- 列宽重排：表格 `min-width: 1080 → 940`，`td.ops 120 → 152` 且 `white-space: normal`（按钮可换行，
  `vertical-align: top`），需求列 96 → 88、Trellis 列 160 → 104、编号 96 → 92、优先级 54 → 52、
  状态 60 → 58、截止 76 → 72、勾选列 48 → 40。

验证（本地 Chromium + ego lite 双环境实测）：

- 本地 4403：`.tb-table-wrap` `clientWidth 964 / scrollWidth 964`（修复前 964/1114），
  `td.ops` `152/152`（修复前 120/154），三个操作按钮各 44px；
  标题按钮 `display: block / text-align: left / border 0 / background none / font-size 12px`，
  内层 `font-weight 500 / clamp 2`；长标题实测高度 34px（两行），`scrollHeight 67` 被截断；
  点标题仍打开 `T173768 快速建模开发（前端）` 详情。
- ego lite 宿主浏览器：面板 `1 项 · Z***8 · 已登录`，`clientWidth 1364 / scrollWidth 1364`，
  `td.ops 152/152`，标题按钮与内层样式同本地，点击标题打开同一详情弹窗。
- `node scripts/test.mjs --scope=plugins` → 179 tests / 178 pass / 0 fail / 1 skipped；
  `npx oxfmt --check plugins/witops-core/panel/app.{js,css}` 干净。
## 交互收敛（用户反馈：需求列可点又有「查看」，且不应再跳 WitOps）

原则：面板里已经能看详情，再跳 WitOps 是多余的。于是把入口收敛到「点文本」，并清掉所有外跳。

改动：

- 操作列删掉「查看」按钮，只留「预览」「创建」（`panel/app.js`）。
- 需求列由 `<a target="_blank">` 改为 `button.linklike.story-link`，点击开需求详情弹窗；
  拿不到需求 ID 时退化纯文本（`story-name is-plain`），不再提供外链。
- 弹窗底部删掉「在 WitOps 打开」（`panel/index.html`、`panel/detail.js`），只留「刷新」「关闭」。
- 团队面板同步：`team.html` 引入 `detail.css`/`sanitize-html.js`/`detail.js` 与同款弹窗结构，
  `team.js` 的需求分组标题与子项标题改为 `button.linklike` 打开同一内联弹窗（原来都是 `target=_blank`）。
- 删除不再使用的 `plainClick()`（保留 Ctrl/⌘ 新标签的外跳语义已无意义）。
- `prd.md` R4/R5、AC2/AC3/AC10 按新交互改写并加「变更记录」；`design.md` 与
  `plugins/witops-core/README.md` 同步。

验证（本地 Chromium + ego lite 实测，均读取面板 DOM）：

| 断言 | 本地 | ego |
|---|---|---|
| 面板内 `a[target="_blank"]` 数量 | **0** | **0** |
| 需求列元素 | `button.linklike.story-link` | 同左 |
| 操作列按钮 | `预览`、`创建`（无「查看」） | 同左 |
| 弹窗底部按钮 | `刷新`、`关闭` | 同左 |
| 点需求列 | 弹窗 `R35872 快速建模开发` + `已拆分子任务（2）` | 同左 |
| `td.ops` 宽/内容宽 | 152 / 152 | 152 / 152 |

回归：`node scripts/test.mjs --scope=plugins` → 179 tests / 178 pass / 0 fail / 1 skipped；
`npx oxfmt --check` 对 `panel/app.js`、`panel/detail.js`、`panel/team.js` 干净。
说明：团队面板的端到端验证需要在 team server（4402）的插件面板里跑，本轮只做了与独立面板一致的
结构/脚本接线，未在该模式下实机点过。
## 交互再收敛：编号不再做详情入口

用户反馈「编号可点、标题也可点」是重复，要求视觉上明确表达「能点」。据此：

- 编号恢复纯文本（`span.code`，等宽、次要色），不再绑定点击；
- 每行只剩两处可点：标题（条目详情）与需求列（需求详情）；
- 两处都用链接色 + hover 下划线（`td.title .title-button`、`td.story .story-link` 统一 `var(--tb-accent)`），
  与普通文本一眼可分。

实测（本地 + ego 均读取面板 DOM）：

| 断言 | 本地 | ego |
|---|---|---|
| 编号列按钮数 | 0 | 0 |
| 行内 `button.linklike` | `快速建模开发（前端）`、`R35872` | 同左 |
| 标题/需求色 | `--tb-accent`（`#2563eb`） | `rgb(37, 99, 235)` |
| hover 标题 | `text-decoration: underline`、`cursor: pointer` | — |
| 操作列按钮 | `预览`、`创建` | 同左 |
| `a[target="_blank"]` | 0 | 0 |
| 点标题 | 弹窗 `T173768 快速建模开发（前端）` | 同左 |
