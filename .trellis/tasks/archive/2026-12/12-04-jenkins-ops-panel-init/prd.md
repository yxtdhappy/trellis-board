# PRD：修复 jenkins-ops 面板初始化与凭据组件

- 任务目录：`.trellis/tasks/12-04-jenkins-ops-panel-init`
- 创建人：kanyifei ／ 状态：planning（等 PRD 评审）
- 工作类型：frontend ／ 复杂度：simple ／ 优先级：P2

## 1. 背景

在 4403 客户端页面打开 Jenkins 插件面板时，面板一直显示「未配置」，job 列表为空。排查确认：

- 后端配置正常：`GET /s/<secret>/jenkins-ops/credentials` 返回
  `{"source":"accounts","systemId":"jenkins","accountId":"acc-1","username":"Z0328","hasPassword":true}`；
  `GET /status` 返回 `configured:true`、`connection.ok:true`、`jenkinsVersion:"2.361.4"`、`jobCount:392`。
  accounts-core 中 `jenkins` 系统已绑定 `acc-1`，不是账号未注册。
- 面板前端没有发起任何 `/status`、`/jobs` 请求；iframe 控制台报
  `[trellis] init handler 失败 load is not defined`，以及
  `Uncaught ReferenceError: rpc is not defined @ .../panel/app.js:34`。
- 手动在面板内调用 `load()` 后状态与 job 列表立即正常，证明后端与渲染逻辑本身没问题。

三个独立缺陷：

1. **初始化时序竞态（主因）**：`plugins/jenkins-ops/panel/core/state.js:41-45` 的 `bridge.onInit`
   在 `trellis:init` 到达时调用 `void load()`，但 `load()` 定义在后加载的
   `plugins/jenkins-ops/panel/views/jobs.js`。`TrellisBridge.create()` 在 `core/state.js` 执行时
   立即向父页面发 `trellis:ready`，宿主马上回 `trellis:init`，消息在 `jobs.js` 执行前被处理；
   `bridge.js` 用 `try/catch` 吞掉 `ReferenceError`，而 `state.initialized` 已置 `true`，
   第二次 init 被忽略，面板永远不加载。
2. **`rpc` 残留引用**：`plugins/jenkins-ops/panel/app.js:34` 仍传 `request: rpc`。面板拆分为
   `core/`、`views/` 后 `rpc` 已不存在（旧版 `app.js` 里才有 `function rpc`），导致
   `TrellisCredentialsWidget.mount()` 抛错不执行，凭据来源卡片为空。
3. **凭据组件 CSS 路径写死**：`plugins/accounts-core/panel/widget/credentials-widget.js:15`
   `CSS_HREF = '/api/plugins/accounts-core/panel/widget/credentials-widget.css'`。面板 HTML 里的
   `/api/plugins/` 会被本机宿主改写为 `/s/<secret>/`，但 JS 运行时拼出的绝对路径不会被改写；
   4403 客户端模式下 `/api` 打到远端 Team（插件关闭），CSS 404，widget 即使挂载也无样式。

## 2. 目标

1. Jenkins 面板在 `trellis:init` 到达时能可靠完成首次加载，不再依赖脚本加载顺序。
2. 凭据来源卡片能在 Jenkins 面板正常挂载并显示 accounts-core 中的 Jenkins 账号。
3. 凭据组件的 CSS 在 dev（4401/4517 直连）与 client（4403 经 Vite 代理）两种模式下都能加载。
4. 不回归 accounts-core 与 witops-core 面板（两者也使用同一凭据组件）。

## 3. 非目标

- 不修改后端凭据解析、capability 解析或 accounts-core 存储逻辑。
- 不重构 `TrellisBridge` 协议或宿主 `trellis:init` 的发送时机。
- 不统一改造其他插件的 `onInit` 写法（即使存在类似模式，另开任务）。
- 不引入构建步骤、ES module 或新依赖；面板保持 classic script。

## 4. 功能需求

### R1 初始化时序

- `plugins/jenkins-ops/panel/core/state.js` 的 `onInit` 处理器在 `load` 尚未定义时不得直接调用它。
- 首次加载应等到 DOM 解析完成（`DOMContentLoaded`）后再执行 `load()`；若 init 到达时文档已就绪，
  则立即执行。
- `state.initialized` 的置位必须与「已安排加载」一致，避免第二次 init 把首次加载吞掉。
- 加载失败时不得静默：至少保留现有 `console.error` 可观测性。

### R2 凭据组件挂载

- `plugins/jenkins-ops/panel/app.js` 传给 `TrellisCredentialsWidget.mount()` 的 `request` 必须是
  当前 `TrellisBridge` 的请求函数，签名兼容 `request(method, path, body)`。
- 面板加载后 `#credentials` 区域出现凭据卡片，显示来源「统一账号」与账号 `Z0328`（密码不明文）。

### R3 凭据组件样式

- `plugins/accounts-core/panel/widget/credentials-widget.js` 的 CSS 地址应基于 widget 脚本自身
  加载 URL 推导（同目录 `credentials-widget.css`），不得写死 `/api/plugins/...` 绝对路径。
- 脚本被动态加载、`document.currentScript` 为空时保留一个可用的回退地址。
- 样式只加载一次；重复 `mount()` 不重复插入 `<link>`。

## 5. 约束

- 面板是 classic script，加载顺序由 `plugins/jenkins-ops/panel/index.html` 固定：
  `core/state.js` → `core/polling.js` → `views/jobs.js` → `views/build.js` → `dialogs/settings.js` → `app.js`。
- 面板运行在 `sandbox="allow-scripts"` 的 iframe 中，不能依赖 `allow-same-origin`。
- 只改 `plugins/` 下的面板与 widget 文件；不触碰 `packages/web`、`packages/server` 或 `.worktree` 实例代码。
- 不提交 `.worktree/` 下的本地数据或日志。

## 6. 验收标准

- [ ] 4403 页面打开 Jenkins 插件：`#conn` 显示 `Jenkins 2.361.4`（不再停留在「未配置」）。
- [ ] job 列表加载出真实数据（当前环境 `repositoryId=all` 为 2 个 job）。
- [ ] 面板控制台不再出现 `load is not defined` 与 `rpc is not defined`。
- [ ] 凭据卡片可见，来源为「统一账号」，账号为 `Z0328`，密码不显示明文。
- [ ] 网络面板中 `credentials-widget.css` 返回 200，且 URL 位于当前面板的 secret 前缀下。
- [ ] accounts-core 面板与 witops-core 面板的凭据卡片仍正常显示（无回归）。
- [ ] `node --check` 通过三个改动文件；`node --test plugins/jenkins-ops/test/*.test.js`
      与 `node --test plugins/accounts-core/test/*.test.js` 通过。
- [ ] 改动文件经 `node_modules/.bin/oxfmt --check` 通过（只格式化本次改动文件）。

## 7. 验证方式

1. 静态检查：`node --check` + 定向单测（见上）。
2. 真实页面验收：用 ego 浏览器打开 `http://localhost:4403/`，进入 Jenkins 插件，读取 `#conn`、
   job 列表、`#credentials` 文本，并检查控制台与网络请求。
3. 回归：在 accounts-core 面板与 witops-core 面板确认凭据卡片仍渲染、CSS 200。

## 8. 风险与回滚

- 风险低：三处都是局部前端修复，不改协议与后端。
- 若 `DOMContentLoaded` 方案在极端慢加载下仍不可靠，回退为把 `load()` 移入 `core/state.js`
  或由 `views/jobs.js` 在定义后主动触发一次 `state.pendingLoad`；两种方案都不改宿主。
- 回滚：`git checkout -- plugins/jenkins-ops/panel/core/state.js
  plugins/jenkins-ops/panel/app.js plugins/accounts-core/panel/widget/credentials-widget.js`。
