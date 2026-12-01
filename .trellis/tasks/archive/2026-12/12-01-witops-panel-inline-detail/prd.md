# witops-core 面板内联渲染工作项详情

## 背景

`witops-core` 面板（桌面/本机插件宿主 4517，standalone 模式，页面为 `plugins/witops-core/panel/index.html`
+ `panel/app.js`）里，「需求」列是一个外链：

- `plugins/witops-core/panel/app.js:296-320 storyCell()` 生成 `<a href=item.storyUrl target="_blank">`；
- `item.storyUrl` 由 `plugins/witops-core/index.js:339-345 itemLink()` 拼成
  `${config.baseUrl}/#${webRoot}/commonDetail/nodeTaskDetail/${type}/${id}`。

点击后浏览器打开 WitOps 详情页。但 WitOps 同一账号只保留一个有效 token：

- 插件只在需要时登录：`plugins/witops-core/auth.js:110-130 ensureToken()` 复用内存/`ctx.store` 里的
  token，缺失才 `login()`；`auth.js:132-150 authorized()` 遇 401/403（平台码 `40300`）自动重登一次；
- 插件启动不登录，首次面板请求（`/mine` → `session.authorized`）才登录，此刻浏览器会话被挤掉；
- 反过来，用户在浏览器重新登录后，插件的 token 失效，下次面板请求又会重登。

结果是：只要想在面板里看任务/需求内容，就必须跳到浏览器，并在两边反复被踢。面板已经把
`/mine` 列表拉回来了，详情却仍要外跳，这是体验上的断点。

## 目标

在面板内直接展示需求/缺陷/任务/工单的详情：请求走插件自己的平台会话，弹窗渲染，不再依赖浏览器
会话；外跳降级为兜底入口。

## 需求

- R1：新增面板后端路由 `GET /item-detail?type=&id=`，用既有 `session.authorized()` 调平台统一详情
  接口 `client.nodeTaskDetail({ id, type })`（覆盖需求 3 / 缺陷 2 / 任务 4 / 工单 0），返回归一化后的
  详情；平台缺少该接口时按 `story/detail`、`task/detail` 顺序回退。
- R2：详情弹窗在面板内以 `<dialog>` 渲染，包含：编号+标题、状态、优先级、负责人、截止日期、模块、
  迭代、类型、父需求、描述、附件列表；需求额外渲染子任务表；工时作为可选区块。
- R3：描述字段按白名单消毒后渲染 HTML（保留标题、段落、列表、加粗/斜体、链接、图片、表格、代码块），
  剥离 `script/style/iframe/object` 等标签、`on*` 事件属性与 `javascript:`/`data:` 协议；链接补
  `target="_blank" rel="noopener noreferrer"`。
- R4：条目详情只有「标题」一个入口，需求详情走「需求列」；「编号」是纯文本标识（不重复做入口），
  「操作」列不再放「查看」。两处可点文本都用链接色 + hover 下划线，让「能点」一眼可见。
- R5：面板与弹窗内不再提供任何跳转 WitOps 的链接（无「在 WitOps 打开」，`Ctrl/⌘` 点击也不新开标签）。
- R6：加载中 / 加载失败（可重试）/ 无权查看（403）三态明确；失败不清空已渲染的弹窗标题，错误就地显示。
- R7：同一工作项的详情在面板内缓存 30s，避免反复开关弹窗重复请求；`refresh=1` 可强制刷新。
- R8：不改动现有 `/mine`、`/dispatch`、`/auth` 等路由的响应字段；`dispatch.js` 现有的详情获取语义
  （回退顺序、错误类型）保持不变，仅抽成共用函数。

## 约束

- 面板运行在 sandbox iframe 内（`packages/web/src/features/plugins/PluginPanel.tsx:226`），所有请求必须
  走 `window.TrellisBridge`（`/plugin-ui/v1/bridge.js`）的命名空间，不能直连平台域名。
- 面板 UI 遵循 `.trellis/spec/backend/plugin-runtime.md` §7.2：颜色只用 `--tb-*` 令牌，通用组件用
  `/plugin-ui/v1/` 的 `TrellisUI`；`TrellisUI.el()` 没有 `innerHTML` 入口，消毒后的节点必须逐节点构造
  DOM（`DOMParser` 解析 + 白名单克隆），不得对平台字符串直接 `innerHTML`。
- 面板内 `window.confirm/alert/prompt` 无效，二次确认用 `TrellisUI.confirm()` 或面板自己的 `<dialog>`。
- 不新增平台登录、不改 `auth.js` 的登录/重登策略：本改动不得让插件请求额外挤占浏览器会话。
- 不引入第三方依赖（消毒器零依赖，与 `plugins/witops-core/html-to-markdown.js` 的风格一致）。
- 文件行数：新逻辑放新模块（`plugins/witops-core/detail.js`、`panel/detail.js`、
  `panel/sanitize-html.js`），`index.js` 只加路由接线与导出，`panel/app.js` 只加事件绑定。
- 提交进**主仓库** `trellis-board`（`plugins/` 下的嵌套仓库 `.git` 已落后于主仓库，只在主仓库提交）；
  提交前确认嵌套仓库里他人的未提交改动不被带入。
- 交付走 Trellis 流程：PRD 评审 → `task.py start` → 实施 → 验证 → commit → archive。

## 非目标

- 不在面板里编辑/流转平台工作项（状态变更、评论、工时登记）——只读详情。
- 不解决 token 互斥本身（不给插件配独立账号、不改单会话限制），只消除「看详情必须外跳」的依赖。
- 不做团队模式面板（`teamMode` → `panel/team.html`）；本次只覆盖 standalone `index.html` 面板。
- 不做需求/任务树的全量浏览页；子任务只展示当前需求的直接子项。

## 验收标准

- [ ] AC1：面板点「需求」列内容，弹出详情弹窗，请求 `GET /item-detail` 成功，描述中的标题/列表/表格/
      代码块/图片正常渲染，无 `script` 执行、无 `onclick` 属性残留。
- [ ] AC2：点标题打开对应类型（需求/缺陷/任务/工单）的详情，点需求列打开需求详情；一行里只有这两处可点，
  「编号」为纯文本，「操作」列只有「预览」「创建」。
- [ ] AC3：面板与弹窗内不存在跳转 WitOps 的链接；`Ctrl/⌘/Shift` 点击与中键点击都不会新开标签页。
- [ ] AC4：需求详情包含子任务表（编号/标题/状态/负责人），无子任务时显示空态文案。
- [ ] AC5：附件列表渲染名称，缺失时不显示该区块；工时区块在无数据时不渲染空表。
- [ ] AC6：平台返回 403/404/网络错误时弹窗显示对应文案且可重试，不抛出未捕获异常。
- [ ] AC7：`GET /item-detail` 参数非法（类型不在 0/2/3/4、缺 `id`）返回 400 且错误码可读。
- [ ] AC8：`node --test plugins/witops-core/test/*.test.js`（或 `node scripts/test.mjs --scope=plugins`）全绿，
      新增用例覆盖成功、兜底、403、参数非法与消毒规则。
- [ ] AC9：`npx oxfmt --check` 对改动文件无告警；面板 CSS 无十六进制/`oklch` 颜色字面量。
- [ ] AC10：4403 实机手工验收：点需求列开弹窗、弹窗内滚动、同源不再有新标签外跳；面板登录态
      失效时弹窗显示可重试错误而不是白屏。

## 变更记录

- 2026-12-01：按用户反馈收敛交互——面板内已能看详情，再跳 WitOps 属于多此一举。
  因此删除操作列「查看」按钮、弹窗底部「在 WitOps 打开」、需求列外链与 `Ctrl/⌘` 新标签兜底；
  条目详情入口只留「标题」，需求详情走「需求列」，编号改回纯文本（团队面板同步改造）。
  R4/R5 与 AC2/AC3/AC10 已按此改写。
