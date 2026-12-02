# 实施：灰度、对账与文档

1. 新增 `scripts/extref-reconcile.mjs`（只读对账 CLI + 可导入函数）。
2. 新增 `packages/server/test/external-refs-e2e.test.js`（双客户端并发 + 对账）。
3. `.trellis/spec/backend/desktop-realtime-sync.md` 补「外部关联派生（SQLite v21）」契约。
4. `.trellis/spec/backend/plugin-runtime.md` §8/§8.1 能力表与契约。
5. `plugins/witops-core/README.md` 补「外部关联」章节与灰度开关说明。
