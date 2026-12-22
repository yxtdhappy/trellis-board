# 实施：服务端外部关联 API

1. `packages/server/team/errors.js` 增加 `EXTERNAL_REF_CONFLICT`。
2. 新增 `packages/server/team/external-refs/service.js`（认领/查询/解绑/改指/释放）。
3. 新增 `packages/server/team/http/routes/links.js` 并在 `packages/server/team/http.js` 注册。
4. 新增 `packages/server/test/external-refs-routes.test.js`。
5. 验证：`node --test packages/server/test/*.test.js`（610 pass）。
