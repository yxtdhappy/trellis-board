# 插件命名、架构与目录约定

> **主线定位**：插件只随本机桌面 EXE 或独立 `plugin-host/host.mjs` 运行；Team 服务端不承载插件。仓库随附的 6 大内置插件（`witops-core`、`scenario-copilot`、`jenkins-ops`、`accounts-core`、`acp-dispatch`、`a2a-intake`）都是 client 角色下的全能力插件，不再区分 `standalone` / `team`。`plugin.json` 应保持极简，技术调优项下沉为代码默认值，除账号/凭据相关信息外做到启用即用。

## 零配置清单

- 六个内置插件的 `plugin.json` 只保留身份、能力、面板与权限，`config` 一律为 `{}`；需要用户填写的只有
  `accounts-core` 的账号、`scenario-copilot` 的 LLM/目标账号等业务凭据，其余参数由代码默认值与运行时推导：
  - 工作区/分支/负责人：宿主下发的 `trellis.projects`（桌面端来自 `localAssociations`）；
  - 插件可写目录：SDK `ctx.paths.dataDir`（`<dataDir>/plugin-data/<pluginId>`）；
  - 回调地址与本地 Token：桌面 loopback 宿主与插件自动生成并持久化。
- `targets` 声明插件的主线目标，内置插件为 `["desktop"]`；服务端目标已移除。
- 需要区分环境的技术参数仍可写入 `config` 覆盖默认值，但不得再要求手工填写本机绝对路径。

- 插件目录名必须等于 `plugin.json` 的 `id`，例如 `plugins/scenario-copilot/` ↔ `"id": "scenario-copilot"`。
- `id` 使用小写 kebab-case，2–32 个字符，建议 `<领域>-<能力>`：`acp-dispatch`、`witops-intake`、`scenario-copilot`。
- 不在 `id` 里重复宿主名：`plugins/` 下的插件都属于 Trellis Board，`trellis-board-plugin-` 前缀会让 `/api/plugins/<id>/*`、store key 和配置键变长。
- 需要独立发布时，npm 包名可以用 `trellis-board-plugin-<id>`，manifest `id` 仍保持短名，避免破坏已有配置与路由。
- 面板 id 默认与插件 id 相同；一个插件有多个面板时使用 `<id>-<surface>`。

- 插件入口按 `./plugins/<id>/<sub>` 解析：先找 `<TrellisBoard>/plugins/<id>/<sub>`（用户目录，
  默认 `%LOCALAPPDATA%\TrellisBoard\plugins`），不存在再回落安装目录的 `plugins/<id>/<sub>`。
  用户目录可以只放 `index.js` + `plugin.json` 覆盖安装目录，也可以在 `plugins.json` 登记全新插件。
- 命名之外，插件仓库内不提交任何真实环境信息：本地绝对路径、账号、目标 URL、外部项目大纲/知识库都通过 `config` 注入。

## 面板排序

- `plugins.json` 的插件条目可以写 `"sort": 10`（数字，可省略）。数字小的插件排在前面，同时决定
  `/api/plugins` 的卡片顺序与 `/api/panels` 的面板顺序，优先于 `plugin.json` 里的 `panels[].order`；
  没写的插件保持文件顺序排在后面。
- 插件页直接拖动卡片排序（卡片左上角的 ⠿ 是把手，聚焦后也能用 ↑ ↓）。服务端收到
  `POST /api/plugins/order`（`{"ids": [...]}`）后把 `plugins.json` 的 `plugins` 数组按新顺序重排，
  并依次写入 `sort = 10/20/30…`，插件不重启，看板左侧导航立即重排。

## 跨插件凭据

- 宿主 secret 按插件隔离（`<pluginId>/<key>`），需要共用同一套账号密码时走 capability 而不是共享 secret。
- `plugins/accounts-core` 是统一账号源，提供 `accounts.credentials`（`accounts.list`、`systems.list`、`credential.resolve`）。
  消费方声明 `"permissions": ["capabilities:call"]` 与 `requires: [{ "name": "accounts.credentials" }]`，
  并用 `credentialSource`（`auto`/`accounts`/`local`）+ `accountSystemId` 控制优先级，解析失败时回退本地配置。
- 面板复用 `accounts-core/panel/widget/credentials-widget.js`，只调自己的 `GET /credentials`；密码不进任何 HTTP 响应。
  详见 `plugins/accounts-core/README.md`。

## 面板 UI

- 按钮、输入、表格、字段、标签、对话框、提示条、可搜索下拉框由宿主 `/plugin-ui/v1/` 提供，
  **不要**在插件里复制一份，也不要把通用组件放进 `panel/widget/`（那是给跨插件复用的小组件用的）。
- 颜色只用 `--tb-*` 设计令牌；宿主会把当前主题的计算值下发到面板，换主题/配色无需改插件。
- 引法与 API 见 `.trellis/spec/backend/plugin-runtime.md` 7.2，可视展柜是 `/plugin-ui/v1/demo.html`。

## 插件架构与目录结构

### 设计原则

- **入口薄**：`index.js` 只做配置归一化、依赖创建、路由/能力注册与清理；业务实现下沉到 `server/`。
- **宿主侧与面板侧分离**：Node 侧放 `server/`，浏览器侧放 `panel/`，两侧不共享可变状态，只通过 HTTP 路由交互。
- **按视图/领域拆，不按技术层拆**：不要建 `utils.js`、`api.js`、`render.js` 这类大杂烩；按 `watch`、`mine`、`tasks`、`ci` 或 `accounts`、`systems` 这样的业务边界拆。
- **一个文件一个职责**：一个路由文件、一个 service、一个 view、一个 dialog 各自独立。
- **无构建**：继续使用 Node ESM + 面板经典脚本；不引入 TypeScript 编译、Vue/React 运行时或打包步骤。需要类型时用 JSDoc / `.d.ts` 渐进增强。
- **通用 UI 走宿主**：按钮、输入、表格、字段、标签、对话框、提示条继续使用 `/plugin-ui/v1/`，插件目录只放业务布局与业务组件。
- **跨插件不直接 import**：复用走 capability，面板小组件走 `panel/widget/`，不要形成隐式跨插件依赖。

目录分层参考 DeepSeek Harness 的 host/client 分离与“一个 UI surface 一个模块”，但本项目不引入它的 npm 包、TS 构建和 `lib/` 产物体系。

### 标准目录（中大型插件）

```text
plugins/<id>/
├── plugin.json                 # 唯一 manifest：id/version/permissions/panels/provides
├── index.js                    # 唯一入口：createPlugin + onStart 装配，<= 150 行
├── server/                     # 宿主侧（Node ESM）
│   ├── config.js               # DEFAULTS + normalizeConfig
│   ├── state.js                # 进程内状态、缓存、运行表、定时器
│   ├── routes/
│   │   ├── index.js            # registerRoutes(ctx, deps)
│   │   └── <domain>.js
│   ├── services/
│   │   └── <domain>.js
│   └── capabilities/
│       └── index.js
├── panel/                      # 浏览器侧（经典脚本）
│   ├── index.html
│   ├── app.css
│   ├── app.js                  # 只做 bootstrap：建 store、挂 view、绑导航，<= 150 行
│   ├── core/
│   │   ├── store.js            # 单一状态源 + subscribe/update
│   │   ├── bridge-api.js       # 所有 bridge.get/post 封装
│   │   ├── dom.js              # byId/el/span/cell 等无业务工具
│   │   └── format.js           # 时间、状态、时长格式化
│   ├── views/
│   │   └── <view>.js
│   ├── dialogs/
│   │   └── <dialog>.js
│   ├── components/             # 本插件复用的业务组件
│   └── widget/                 # 只放跨插件复用的小组件
├── test/
│   ├── manifest.test.js
│   ├── routes/
│   ├── services/
│   └── fixtures/
├── assets/                     # agent-skill、模板、静态数据（可选）
└── README.md
```

### 小插件形态

不足 300 行、少于 6 条路由、只有一个面板视图的插件可以保持扁平：

```text
plugins/<id>/
├── plugin.json
├── index.js
├── panel/                      # 可选
├── test/
└── README.md
```

满足任一条件时升级到标准目录：

- `index.js` 超过 300 行，或 HTTP 路由超过 5 条，或出现两个以上独立领域；
- `panel/app.js` 超过 300 行，或出现 3 个以上独立视图/弹窗。

### 目录职责

- `index.js`：只做入口与装配。创建 config/state/services，调用 `registerRoutes`、`registerCapabilities`，用 `ctx.effect` 注册清理；不写具体路由实现和业务编排。
- `server/config.js`：`DEFAULTS`、配置归一化与校验；不读面板、不发请求。
- `server/state.js`：进程内状态、缓存、运行表、定时器；必须提供 `dispose()` 或等价清理入口。
- `server/routes/`：只解析 request、调用 service、返回 `respond(...)`；不写业务规则，不直接访问外部系统。
- `server/services/`：业务规则与外部系统适配；不依赖 `ctx.http`，可直接用 `node:test` 覆盖。
- `server/capabilities/`：只做 capability 注册，内部委托给 `services/`。
- `panel/app.js`：面板 bootstrap；建 store、挂载 view、绑定导航和全局事件，不写具体业务流程。
- `panel/core/store.js`：面板唯一共享状态源；视图通过 `subscribe` 更新，不要每个 view 自己维护一份状态。
- `panel/core/bridge-api.js`：所有 `bridge.get/post` 集中封装；`views/` 不直接调 `bridge`。
- `panel/core/dom.js` / `format.js`：无业务工具；不要放请求、状态和业务判断。
- `panel/views/`：一个用户旅程一个文件；视图之间不互相 import，共享逻辑上提到 `core/` 或 `components/`。
- `panel/dialogs/`：一个弹窗一个文件；大弹窗不要塞进 `views/`。
- `panel/components/`：本插件内部复用的业务组件。
- `panel/widget/`：只放跨插件复用的小组件；通用 UI 仍然走 `/plugin-ui/v1/`。
- `test/`：镜像 `server/` 结构；`fixtures/` 放 fake server、fake client 等测试替身。
- `assets/`：agent-skill、模板、静态数据等非代码资源。

### 文件与命名约束

- 文件名使用小写 kebab-case，例如 `create-workitems.js`、`task-normalize.js`；存量 camelCase 不强制改名。
- `index.js` 与 `panel/` 必须留在插件根目录，这是当前宿主入口和静态资源路由的硬约束。
- 面板新增文件必须登记到插件的 `panelAssets` 白名单（例如 `plugins/witops-core/index.js`），漏登记会得到 404。
- 建议文件上限：`index.js`/`app.js` ≤ 150 行，`routes/*` ≤ 250 行，`services/*` ≤ 400 行，`views/*` ≤ 300 行。
- 不为“统一架构”强行拆分小于 200 行的插件；拆分的目标是边界清晰，不是目录好看。

## 测试

从仓库根目录运行：

```bash
yarn test --scope=plugins
```

等价于 `node --test plugins/*/test/*.test.js`。根 `yarn test` 默认只跑 `packages/*/test` 与 `scripts/test`，不包含这里的插件测试；插件通过 `../../packages/server/plugins/sdk.js` 引用宿主 SDK。
