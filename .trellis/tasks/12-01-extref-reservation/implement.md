# 实施：预占与冲突裁决

1. 新增 `packages/server/team/external-refs/reservations.js`：`listExternalRefConflicts` / `resolveExternalRefConflict` / `sweepExpiredReservations`。
2. 新增 `packages/server/team/http/routes/links-resolve.js`：`GET /conflicts`、`POST /resolve`、`POST /sweep`。
3. `claimExternalRef` 内联回收过期预占。
4. 新增 `packages/server/test/external-refs-reservation.test.js`。
5. 验证：服务端 14 个新用例通过。
