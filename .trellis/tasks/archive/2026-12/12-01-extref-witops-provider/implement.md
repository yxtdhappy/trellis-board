# 实施：witops-core provider

1. 新增 `plugins/witops-core/provider.js`（namespaceOf/refOf/createProvider）。
2. `plugins/witops-core/links.js`：接入 provider，支持 `file|shadow|server` 三源与状态补齐。
3. `plugins/witops-core/dispatch.js`：建任务后 best-effort claim 并写回 `meta.external`。
4. `plugins/witops-core/index.js`：注入 provider 给 links 与 dispatch。
5. 面板：`panel/app.js` 冲突/待同步徽标 + `panel/app.css` 样式。
6. `plugin.json` 声明 `externalNamespaces` 与 `external:read/write`；README 补「外部关联」。
7. 新增 `plugins/witops-core/test/provider-links.test.js`。
