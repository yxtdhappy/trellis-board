# accounts-core 拆分设计

## 目标结构

```text
plugins/accounts-core/
  index.js
  plugin.json
  server/
    config.js
    routes/
      accounts.js
      systems.js
      credentials.js
    services/
      accounts.js
  panel/
    index.html
    app.js
    app.css
    core/
      store.js
      bridge-api.js
      dom.js
      format.js
    views/
      accounts.js
      systems.js
    dialogs/
      account.js
      system.js
    widget/
      credentials-widget.js
      credentials-widget.css
  test/
    manifest.test.js
    routes/
    services/
    panel-assets.test.js
```

## 后端边界

- `index.js`：读取配置、创建 store、注册路由、注册 capability、注册 panelAssets。
- `server/config.js`：默认值、配置归一化、`systemPresets` 解析。
- `server/services/accounts.js`：账号 CRUD、密码写入/清除、系统 CRUD、绑定、凭据解析；依赖注入 `store`、`secrets`、`events`。
- `server/routes/accounts.js`：`/presets`、`/status`、`/accounts*`。
- `server/routes/systems.js`：`/systems*`。
- `server/routes/credentials.js`：`/credentials` 与 `accounts.credentials` capability 方法。

route 只做 HTTP 解析、校验、调用 service、映射响应；service 不 import route，不直接访问 `ctx.http`。

## 面板边界

- `panel/core/store.js`：`{ accounts, systems, selectedAccountId, selectedSystemId, editing, error }` 单一状态与订阅。
- `panel/core/bridge-api.js`：`listAccounts`、`saveAccount`、`deleteAccount`、`savePassword`、`clearPassword`、`listSystems`、`saveSystem`、`deleteSystem`、`resolveCredential`。
- `panel/core/dom.js`：`el`、`clear`、`text` 等无状态工具。
- `panel/core/format.js`：账号显示名、系统标签、状态文案。
- `panel/views/accounts.js`：账号表、工具栏、空态、错误态。
- `panel/views/systems.js`：系统表、绑定账号选择、空态。
- `panel/dialogs/account.js`、`panel/dialogs/system.js`：表单弹窗与校验提示。
- `panel/app.js`：初始化 store/bridge、挂载视图、切换 Tab；不包含业务字段规则。

## 脚本与资源

- 继续使用经典脚本，命名空间 `window.AccountsPanel`。
- `panel/index.html` 按 `dom → format → store → bridge-api → dialogs → views → app` 顺序加载。
- `panelAssets` 使用固定白名单，新增文件必须登记；`asset()` 只读 `panel/` 下白名单文件。

## 测试策略

- `test/routes/`：现有 index.test 的路由断言按账号/系统/凭据拆分，复用同一 setup。
- `test/services/`：密码只写不读、系统绑定、凭据解析、默认 presets。
- `test/panel-assets.test.js`：所有 panel 资源 200 且非空。
- 保留 `test/manifest.test.js` 并迁移到共享 helper（依赖 shared-test-support child task）。

## 风险与回滚

- 风险：面板脚本拆分后加载顺序或全局命名变化导致 404/未定义。
- 回滚：`index.js` 与 `panel/app.js` 保留旧 facade 直到所有资源迁移完成；按后端/面板两个提交范围回滚。
