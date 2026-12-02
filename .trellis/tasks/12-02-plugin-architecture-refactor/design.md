# 插件目录架构重构设计

## 1. 设计结论

- 采用 `plugins/README.md` 已定义的标准目录：`server/` + `panel/` + `test/` + `assets/`。
- 不引入 TypeScript、Vue/React、打包器或 ES module 面板。
- 后端继续 Node ESM；面板继续经典脚本，通过显式命名空间共享模块。
- 拆分以“行为不变”为前提，先测试后拆分，按插件独立迁移。

## 2. 目标结构

```text
plugins/<id>/
├── plugin.json
├── index.js
├── server/
│   ├── config.js
│   ├── state.js
│   ├── routes/
│   ├── services/
│   └── capabilities/
├── panel/
│   ├── index.html
│   ├── app.css
│   ├── app.js
│   ├── core/
│   ├── views/
│   ├── dialogs/
│   ├── components/
│   └── widget/
├── test/
│   ├── manifest.test.js
│   ├── routes/
│   ├── services/
│   └── fixtures/
├── assets/
└── README.md
```

小插件可保持：

```text
plugins/<id>/
├── plugin.json
├── index.js
├── panel/
├── test/
└── README.md
```

## 3. 后端边界契约

### 3.1 `index.js`

只允许：

- 读取 `ctx.config`，调用 `normalizeConfig`；
- 创建 state、service、client；
- 调用 `registerRoutes(ctx, deps)`；
- 调用 `registerCapabilities(ctx, deps)`；
- 注册 schedule / effect / 清理。

禁止：

- 写具体路由处理逻辑；
- 写外部系统请求细节；
- 在模块级保存可变单例。

目标：≤ 150 行。

### 3.2 `server/config.js`

```js
export const DEFAULTS = { ... }

export function normalizeConfig(raw = {}) {
  // 只做归一化、校验、默认值
  return { ... }
}
```

不得读面板、发请求、访问 `ctx`。

### 3.3 `server/state.js`

```js
export function createState() {
  return {
    // Map / cache / run tables
    dispose() { ... },
  }
}
```

所有定时器、Map、缓存必须能从 `dispose()` 释放；`index.js` 用 `ctx.effect` 注册清理。

### 3.4 `server/routes/`

```js
export function registerWatchRoutes(ctx, deps) {
  ctx.http.route('GET', '/watchlist', async (request) => {
    const body = await deps.watchlist.summary()
    return respond(200, body)
  })
}
```

约束：

- 只做 request 解析、service 调用、response 构造；
- 不直接访问外部系统；
- 不保存跨请求状态；
- 一个文件对应一个路由组。

### 3.5 `server/services/`

```js
export function createWatchlistService({ client, store, log }) {
  return {
    async summary(params) { ... },
  }
}
```

约束：

- 不依赖 `ctx.http`；
- 通过注入的 client/store 访问外部世界；
- 可直接在 Node 测试中构造和断言；
- 不返回 HTTP response 结构，只返回业务数据或抛领域错误。

### 3.6 `server/capabilities/`

一个 capability 一个注册函数，内部委托 service；不重复实现业务规则。

## 4. 面板边界契约

### 4.1 经典脚本与命名空间

面板不使用 ES module。每个文件挂到显式命名空间：

```js
;(function (WB) {
  WB.views.watch = {
    mount(root, deps) { ... },
    render(state) { ... },
  }
})(window.WB = window.WB || { views: {} })
```

HTML 按顺序加载：

```html
<script src="/api/plugins/witops-workbench/panel/core/store.js"></script>
<script src="/api/plugins/witops-workbench/panel/core/bridge-api.js"></script>
<script src="/api/plugins/witops-workbench/panel/core/dom.js"></script>
<script src="/api/plugins/witops-workbench/panel/views/watch.js"></script>
<script src="/api/plugins/witops-workbench/panel/app.js"></script>
```

### 4.2 `panel/app.js`

只做：

- 创建 bridge；
- 创建 store；
- 绑定导航与全局事件；
- 调用当前 view 的 `mount`；
- 启动初始加载。

不写具体视图渲染和业务流程。

### 4.3 `panel/core/store.js`

```js
window.WB.store = {
  getState() {},
  setState(patch) {},
  subscribe(listener) {},
}
```

- 单一状态源；
- 视图只读自己需要的 slice；
- 不把 DOM 节点放进 store；
- 不把 bridge 实例放进 store。

### 4.4 `panel/core/bridge-api.js`

- 所有 `bridge.get/post` 集中在这里；
- 返回业务数据或抛统一错误；
- `views/`、`dialogs/` 不直接调用 `bridge`；
- 请求路径和 payload 形状集中可查。

### 4.5 `panel/views/` 与 `panel/dialogs/`

- 一个用户旅程一个 view；
- 一个弹窗一个 dialog；
- view 之间不互相 import；
- 共享展示逻辑上提到 `components/` 或 `core/`；
- 通用 UI 继续使用 `/plugin-ui/v1/`。

## 5. 面板资源登记

每个新增面板文件必须加入插件的 `panelAssets`：

```js
const panelAssets = {
  'app.js': 'text/javascript; charset=utf-8',
  'core/store.js': 'text/javascript; charset=utf-8',
  'views/watch.js': 'text/javascript; charset=utf-8',
}
for (const [name, type] of Object.entries(panelAssets)) {
  ctx.http.route('GET', `/panel/${name}`, () => asset(name, type))
}
```

要求：

- `asset()` 只读 `panel/` 内文件；
- 文件名不允许 `..`；
- HTML 脚本顺序与依赖顺序一致；
- 新增资源必须有 L3 冒烟测试。

## 6. 测试设计

### 6.1 目录

```text
plugins/<id>/test/
├── manifest.test.js
├── index.test.js
├── routes/
│   └── <domain>.test.js
├── services/
│   └── <domain>.test.js
└── fixtures/
```

### 6.2 分层

- L3 功能测试继续使用 `packages/test-support/plugin-runtime.js` 的 `createHarness`，从真实 HTTP/事件入口驱动。
- 纯函数、状态转换、格式化逻辑放 `panel/core` 或 `server/services`，用 `node:test` 直接覆盖。
- 面板 DOM 测试暂不引入 jsdom/happy-dom；先做纯函数 + 资源 200 冒烟。
- 每个插件至少保留 `manifest.test.js` 与 `index.test.js`。

### 6.3 跨插件测试样板

各插件 `test/manifest.test.js` 存在重复。建议在 `packages/test-support/` 增加：

```js
// packages/test-support/plugin-manifest.js
export async function assertPluginManifest({ id, pluginDir, expected }) { ... }
```

各插件只保留差异化断言。该改动属于宿主测试工具，不改变插件运行时。

## 7. 每个插件的目标映射

| 插件 | 后端目标 | 面板目标 | 备注 |
| --- | --- | --- | --- |
| `witops-workbench` | `server/routes/{watch,tests,regressions,ci,settings}.js`；`server/services/{watchlist,test-targets,outline,regression,ci}.js` | `core/` + `views/{watch,mine,tasks,ci}.js` + `dialogs/{test,outline,regression,settings,detail}.js` | 最高风险，先补测试 |
| `witops-core` | `server/routes/{items,session,projects,dispatch,agent}.js`；复用现有领域模块 | `core/` + `views/{list,filters,projects,developers}.js` + `dialogs/{preview,create}.js` | 42 条路由是主要拆分点 |
| `jenkins-ops` | `server/routes/{settings,jobs,builds,queue}.js`；`server/services/jenkins/{client,jobs,builds,queue,artifacts}.js` | `core/` + `views/{connection,jobs,job,build,settings}.js` | `jenkins-client.js` 按资源拆 |
| `scenario-copilot` | `server/routes/{runs,outlines,regressions}.js`；`server/services/scenario/{process,runs,outlines,regressions}.js` | `core/` + `views/{tasks,runs,detail}.js` + `dialogs/outline.js` | 进程/运行状态独立 |
| `accounts-core` | `server/routes/{accounts,systems,credentials}.js`；`server/services/accounts.js` | `core/` + `views/{accounts,systems}.js` + `dialogs/` | 两个 Tab 天然边界 |
| `acp-dispatch` | `server/routes/{dispatch,runs}.js`；`server/services/{acp-client,sessions,runs}.js` | `core/` + `views/{runs,detail}.js` | 合并重复派发路径 |
| `a2a-intake` | 保持 `index.js` | 保持 `panel/app.js` | 低于阈值，暂不拆 |

## 8. 依赖关系

```text
基线测试与指标
  └─ 共享测试脚手架（manifest helper）
       └─ 试点插件（accounts-core）
            ├─ witops-workbench（先补测试）
            ├─ witops-core
            ├─ jenkins-ops
            ├─ scenario-copilot
            └─ acp-dispatch
```

- `witops-workbench` 不得在其他插件之前直接大拆；它必须先有测试基线。
- 共享 manifest helper 可以先做，也可以与试点插件一起做。
- 各插件之间没有代码依赖，迁移顺序可调整，但验证命令一致。

## 9. 验证设计

每个阶段至少运行：

```bash
yarn test --scope=plugins
node_modules/.bin/oxlint plugins
```

每个插件额外：

```bash
yarn test --scope=plugins --file=<plugin>
```

面板改动额外：

- 检查 `/api/plugins/<id>/panel`、`app.js`、`app.css`、新增模块均返回 200；
- 手工冒烟主要视图与弹窗；
- 对比拆分前后的路由列表、capability 列表、manifest 字段。

## 10. 回滚设计

- 每个插件一个独立 commit/child task，可单独 revert。
- 拆分前记录基线：`yarn test --scope=plugins`、`oxlint plugins`、静态扫描指标。
- 面板拆分按 view 粒度提交；单个 view 出问题时可只回滚该 view 与 `panelAssets` 登记。
- 后端拆分按 route group 粒度提交；保留 `index.js` facade，出问题时可恢复原注册顺序。

## 11. 备选方案与取舍

### TypeScript 全量迁移

放弃。原因：需要双端构建、发布产物、用户覆盖目录与 EXE 嵌入链路改造；当前收益不足以抵消复杂度。

### Vue/React 面板

放弃。原因：sandbox iframe + 经典脚本 + `panelAssets` 白名单 + 离线 EXE；引入 runtime 和构建链会显著增加分发与版本兼容成本。宿主 UI 已提供通用组件。

### 保持现状只拆后端

放弃。面板 `app.js` 的 1537 行与多视图耦合是当前主要维护风险，必须一起规划。

## 12. 风险

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| `witops-workbench` 无测试 | 拆分无法证明行为不变 | 先补 manifest、路由、纯函数、资源冒烟测试 |
| 面板经典脚本顺序敏感 | 加载顺序错误导致运行时错误 | HTML 顺序显式、每个模块挂命名空间、资源 200 测试 |
| `panelAssets` 漏登记 | 新模块 404 | 拆分清单中逐文件登记，测试覆盖 |
| 路由迁移改变注册顺序 | 路由冲突或覆盖 | 保持注册顺序，记录路由列表对比 |
| 跨插件测试 helper 改动影响宿主 | 插件测试集体失败 | helper 向后兼容，先加新 API 再迁移 |
| 拆分范围蔓延 | 变成功能重构 | PRD 明确行为不变，禁止顺手改文案/默认值 |
