---
mode: inline-self-check
agent: main-session
session: pi
commit:
---

# Check Report：jenkins-ops 面板初始化与凭据组件

## 检查范围

- `plugins/jenkins-ops/panel/core/state.js`
- `plugins/jenkins-ops/panel/app.js`
- `plugins/accounts-core/panel/widget/credentials-widget.js`

## 对照 PRD

| 需求 | 结果 | 证据 |
| --- | --- | --- |
| R1 初始化时序：init 到达时 `load` 未定义也不直接调用 | 通过 | `state.js` 改为在 `DOMContentLoaded` 后执行 `load()`；`state.initialized` 在安排加载时置位 |
| R2 凭据组件挂载 | 通过 | `app.js` 改为 `bridge.request(method, path, body)`；4403 面板 `#credentials` 显示「统一账号 / Z0328」 |
| R3 CSS 路径 | 通过 | widget 用 `document.currentScript.src` 推导同目录 CSS；4403 下 CSS 200，URL 位于 `/local-plugin/s/<secret>/` |
| 无回归 | 通过 | accounts-core 面板正常；witops-core 面板正常加载，CSS 200；`available:false` 时按设计隐藏卡片 |

## 静态检查

```text
$ node --check plugins/jenkins-ops/panel/core/state.js
$ node --check plugins/jenkins-ops/panel/app.js
$ node --check plugins/accounts-core/panel/widget/credentials-widget.js
syntax OK

$ node_modules/.bin/oxfmt --check <三个改动文件>
All matched files use the correct format.
```

## 单元测试

```text
$ node --test plugins/jenkins-ops/test/index.test.js \
    plugins/jenkins-ops/test/accounts-integration.test.js \
    plugins/jenkins-ops/test/manifest.test.js
# tests 29 / pass 29 / fail 0

$ node --test plugins/accounts-core/test/index.test.js \
    plugins/accounts-core/test/manifest.test.js
# tests 11 / pass 11 / fail 0
```

## 浏览器验收（ego，4403 客户端页面）

打开 `http://localhost:4403/` → 点击「Jenkins 构建」：

- `#conn`：`Jenkins 2.361.4`（修复前为静态「未配置」）
- job 列表：`{fat}luban_mdp-backend-service`、`{fat}luban_mdp-backend-web` 两条
- `#credentials`：`凭据来源 统一账号 账号 Z0328 系统 jenkins`
- `#credentials .tw-card` 存在；`load` 在 iframe window 上为 `function`
- `credentials-widget.css`：`status=200`、`transferSize=1599`，URL 为
  `http://localhost:4403/local-plugin/s/dev-local-plugin-secret/accounts-core/panel/widget/credentials-widget.css`
- 注入 `console.error` / `window.error` / `unhandledrejection` 收集器后重新加载面板：
  `errors: []`，无 `load is not defined`、无 `rpc is not defined`

回归：

- accounts-core 面板：显示「1 个账号 · 1 个系统」，Jenkins 系统绑定 Z0328。
- witops-core 面板：正常加载（9 项工作项，已登录），CSS 200；`/credentials` 返回
  `{"available":false,"source":"local","systemId":"witops"}`，widget 按设计隐藏卡片。

未验证：4401 dev 页面当前停在登录页，未登录故未做 4401 验收；改动不依赖 origin，CSS 由脚本 URL 推导。

## 结论

未发现需要修复的问题。三个改动均通过语法、格式、定向单测与真实页面验收。
