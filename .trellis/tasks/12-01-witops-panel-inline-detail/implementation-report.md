# Implementation Report: 12-01-witops-panel-inline-detail

## Summary

`witops-core` 面板改为在自己的 iframe 内弹窗渲染工作项详情，需求/缺陷/任务/工单四类数据都走插件已有的
WitOps 客户端，浏览器里的 WitOps 会话不再被插件登录挤掉；平台富文本描述按白名单解析成节点树重建 DOM，
不引入 `innerHTML`；`Ctrl/⌘/Shift/Alt` 或中键点击需求编号仍按原生链接在浏览器新标签打开，保留跳转兜底。

## Changed Files

- `plugins/witops-core/detail.js`（新增）：`ITEM_KINDS`/`DETAIL_TYPES`/`detailType()`/`fetchDetail()`/
  `normalizeAttachments()`/`detailExtras()`。详情回退顺序 `nodeTask/detail` → 需求 `story/detail`、
  其余 `task/detail`，返回 `{ detail, source }`；鉴权错误直接抛，其余错误继续尝试下一个接口。
- `plugins/witops-core/dispatch.js`：删除内联的 `fetchDetail()` 实现，改为复用 `detail.js`，
  下发与面板从此共用同一套回退与错误吞并规则。
- `plugins/witops-core/index.js`：
  - 新增 `GET /item-detail?type=<0|2|3|4>&id=<businessId>`，返回
    `{ item, children, childrenError, source, fetchedAt }`；`item` 由列表同款 `normalizeItem()` 派生，
    再并入 `detailExtras()`；`type=3` 时用 `client.childTask` 拉子任务并拍平（失败只置 `childrenError`）。
  - 面板静态资源改为 `panelAssets` 白名单表（`app.js`/`app.css`/`detail.js`/`detail.css`/`sanitize-html.js`，
    team 模式追加 `team.js`），避免新增文件漏注册路由。
  - `ITEM_KINDS` 改为从 `detail.js` 导入，`ALLOWED_TYPES = DETAIL_TYPES`，删除重复的类型表。
- `plugins/witops-core/panel/sanitize-html.js`（新增）：零依赖经典脚本，`parseSafeHtml()` 把平台 HTML
  解析成节点描述树，`toFragment()` 逐节点 `createElement/createTextNode`；标签/属性/URL 三层白名单，
  `script/style/iframe/svg/form` 连同内容丢弃，`img` 没有可用 `src` 时整节点丢弃，未知标签拆壳，
  `code` 只接受 `language-*` 类名。
- `plugins/witops-core/panel/detail.js`（新增）：弹窗控制器，30s 内存缓存、`requestSeq` 防串号、
  父需求递归打开、子任务表、附件列表、401/403/404 文案、刷新与关闭。
- `plugins/witops-core/panel/detail.css`（新增）：弹窗宽度 `min(920px, calc(100vw - 32px))`、
  62vh 滚动正文、富文本排版（标题/列表/引用/代码/图片/表格）与子任务表，全部使用 `--tb-*` 令牌。
- `plugins/witops-core/panel/index.html`：新增 `#detail-dialog` 结构与 `detail.css` 引用，
  脚本顺序 `sanitize-html.js` → `detail.js` → `app.js`。
- `plugins/witops-core/panel/app.js`：需求列/编号/标题/操作列「查看」四个入口打开弹窗；
  外链只在 `plainClick()`（左键且无修饰键）时拦截，其余保持浏览器默认行为。
- `plugins/witops-core/test/detail-routes.test.js`（新增，7 例）：需求详情含子任务、任务详情带父需求、
  统一详情缺失回退 `storyDetail`、400/404、token 模式下 401、平台异常不返回 200、面板资源白名单。
- `plugins/witops-core/test/sanitize-html.test.js`（新增，6 例）：结构保留、脚本与事件属性剥离、
  危险 URL/站内路径、未知标签与 `language-*`、未闭合与注释、`toFragment` 补 `target`/`rel`。
- `plugins/witops-core/README.md`：新增「面板内联详情」契约与测试命令。
- `.trellis/spec/backend/plugin-runtime.md`：修正 §7.1 的 sandbox/调试事实（真实 sandbox 属性、
  Playwright 可用 `page.frames()` 进入面板断言、frame URL 被重写为 `/local-plugin/s/<secret>/…`），
  新增 §7.3「第三方富文本的渲染契约」。

## Design Decisions

- **详情读取放进 `detail.js` 而不是留在 `dispatch.js`**：下发和面板都要同一条回退链；抽出后
  `dispatch.js` 只剩一行委托，避免两处字段/回退顺序分叉。
- **子任务并入 `/item-detail` 响应**：设计稿原计划面板再调 `/children`，实测该路由只在 team 模式注册，
  standalone 面板会拿到 `404 插件没有该路由`；改为服务端一次返回，面板少一次请求也消除了模式差异。
- **白名单解析器自己写、不用 `innerHTML`**：`sandbox` 不允许放宽，第三方 sanitizer 会引入依赖；
  纯字符串解析可直接用 `node:test` 覆盖（`test/sanitize-html.test.js`），且面板侧只做 `createElement`。
- **工时明细未做**：PRD 把工时列为可选区块，`witops-client.workHours()` 目前没有调用方、fixture 也没有
  对应路由，无法验证字段形状；面板只展示 `expectHour`（预计工时），已在本报告与 check-report 中登记。
- **只向主仓库提交**：`plugins/` 是嵌套 Git 仓库且含他人未提交改动，主仓库跟踪的
  `plugins/witops-core/*` 才是当前运行版本，提交面保持单一。

## Verification

- `node --test plugins/witops-core/test/*.test.js` → 97 pass / 0 fail（含新增 13 例）。
- `node scripts/test.mjs --scope=plugins` → 175 tests / 174 pass / 0 fail / 1 skipped。
- `node --test packages/server/test/*.test.js` → 581 pass / 0 fail（确认 `dispatch.js` 重构无回归）。
- `npx oxfmt --check` 9 个改动文件 → clean。
- 实机（`.worktree/trellis-board-dev` 副本 + 4517 重启 pid 138908）：
  `/panel/{detail.js,detail.css,sanitize-html.js}` 均 200；`/item-detail?type=9` → 400；
  `/item-detail?type=4&id=99999999` → 404；真实数据 `/item-detail?type=4&id=173768` →
  `source=nodeTaskDetail`、描述 801 字符；`/item-detail?type=3&id=35872` → 描述 87664 字符、
  子任务 2 条（T173767/T173768）。
- 浏览器（4403 + Playwright）：需求列点击后 URL 不变、iframe 内 `dialog` 打开并渲染
  `p/a/h2/table/colgroup/tbody/tr/th/strong/td/img/h3/code/h4/ol/li/hr`，`script` 0 个、
  `on*` 属性 0 个，子任务表两行标题正确；「查看」打开 T173768 任务详情并显示「父需求 R35872」；
  `Ctrl`+点击需求链在新标签打开 `https://witops.weintdata.cn/…#/…/nodeTaskDetail/3/35872`，弹窗不开。

## Known Limits

- `/item-detail` 的平台 5xx 最终表现为 404「平台任务不存在」（`fetchDetail` 沿用下发的错误吞并语义），
  面板文案未区分「平台不可用」；本次未改动该语义，如需区分要在 `detail.js` 里保留最后一个错误。
- 附件只展示平台给的名称与链接，平台未给 URL 时不可下载。
