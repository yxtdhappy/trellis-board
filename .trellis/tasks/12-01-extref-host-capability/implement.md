# 实施：ctx.external 与命名空间白名单

1. `packages/server/plugins/protocol.js`：新增 6 个方法、权限映射、超时与 1012/1013/1014 错误码。
2. `packages/server/plugins/version.js`：校验 `externalNamespaces`（格式、去重、配套 external:read）。
3. `packages/server/plugins/sdk.js`：`ctx.external.find/list/claim/release/unbind/repoint`。
4. `packages/server/plugins/supervisor.js`：`handleExternalRef` + `assertNamespace`。
5. 新增 `packages/server/test/plugin-external-refs.test.js`；`plugin-runtime.md` §8/§8.1 更新。
