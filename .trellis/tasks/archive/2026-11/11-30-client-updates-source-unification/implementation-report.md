# 实施报告：服务端统一托管客户端更新源（管理员页面配置）并移除构建期更新地址

## 变更文件
- 数据库与迁移：`packages/server/database-sql/v19.js`、`packages/server/database-sql/index.js`、`packages/server/database-migrations.js`、`packages/server/database.js`
- 服务端更新源配置与代理：`packages/server/team/client-updates-config.js`、`packages/server/team/http/client-updates.js`、`packages/server/team/http/routes/admin.js`、`packages/server/team/http.js`
- 前端仅系统管理员可见配置页：`packages/web/src/api/admin/types.ts`、`packages/web/src/api/admin/client-updates.ts`、`packages/web/src/api/admin.ts`、`packages/web/src/features/admin/ClientUpdatesTab.tsx`、`packages/web/src/pages/admin/AdminPage.tsx`
- 桌面端与构建清理：`packages/desktop/src-tauri/build.rs`、`packages/desktop/src-tauri/src/update.rs`、`packages/desktop/src-tauri/src/update/tests.rs`、`scripts/lib/env-schema.mjs`、`scripts/build.mjs`、`.github/workflows/windows.yml`
- 测试与文档：`packages/server/test/team-client-updates.test.js`、`packages/server/test/database.test.js`、`packages/server/test/database-v10.test.js`、`packages/server/test/fixtures/database-v9-upgrade.js`、`.env.example`、`docs/client-auto-update.md`、`packages/desktop/README.md`、`.trellis/spec/desktop/tauri-commands/index.md`、`.trellis/spec/backend/desktop-agent-runtime.md`

## 关键决策
- 彻底移除构建期 `TRELLIS_UPDATE_SERVER`，桌面客户端统一向所连 Team 服务端 `<serverUrl>/client-updates` 请求更新。
- 服务端在线更新源配置持久化在 SQLite `system_client_updates_config`，仅系统管理员可见与可改，保存后实时热生效，不引入额外环境变量。
- 在线源采用服务端透明流式代理（`latest.json` 强制 `no-store` 且 ≤ 64 KiB，`.zip` 流式透传并在断连时中止上游）。

## 验证结果
- Node 单元测试（30/30 通过）、Rust 单元测试（21/21 通过）、前端 `yarn build --target=web` 通过、本地 API E2E 验证通过（见 `api-e2e-report.md`）。
