# 实施计划：服务端统一托管客户端更新源（管理员页面配置）并移除构建期更新地址

## 1. 有序实施清单

1. **数据库 Schema v19（`packages/server/database-sql/v19.js`、`database-migrations.js`、`database.js` 及相关 DB 测试）**
   - 新增 `system_client_updates_config` 表及 `ensureV19Schema(db)`，更新 `DATABASE_SCHEMA_VERSION = 19` 及表清单断言。
2. **服务端配置服务与管理员 API（`packages/server/team/client-updates-config.js`、`packages/server/team/http/routes/admin.js`）**
   - 实现 `normalizeClientUpdatesUrl`、`createClientUpdatesConfigService`（读取、校验落库 + 审计日志、连通性测试）。
   - 在 `admin.js` 挂载 `GET/PATCH /api/admin/client-updates/config` 与 `POST /api/admin/client-updates/config/test`（严格 `requireAdmin(actor)`）。
3. **服务端 `/client-updates` 双源托管与代理（`packages/server/team/http/client-updates.js`、`packages/server/team/http.js`）**
   - 改造 `createClientUpdatesHandler` 支持 `getUpstreamUrl` 动态读取，实现本地目录默认模式与在线流式代理模式。
   - 在 `http.js` 接线 `clientUpdatesConfig` 服务并 `await serveClientUpdates(...)`。
4. **前端仅系统管理员可见配置页（`packages/web/src/api/admin/`、`packages/web/src/features/admin/ClientUpdatesTab.tsx`、`packages/web/src/pages/admin/AdminPage.tsx`）**
   - 新增 API 客户端封装与类型定义。
   - 实现 `ClientUpdatesTab.tsx`（模式徽标、本地目录展示、在线地址表单、测试连接、保存、恢复本地目录）。
   - 在 `AdminPage.tsx` 注册 `client-updates` Tab，仅 `systemAdmin` 可见。
5. **客户端与构建脚本清理（`packages/desktop/src-tauri/`、`scripts/`、`.github/workflows/windows.yml`）**
   - 移除 `build.rs`、`update.rs`、`update/tests.rs` 中的 `TRELLIS_UPDATE_SERVER` 与 `compile_base`。
   - 移除 `scripts/lib/env-schema.mjs`、`scripts/build.mjs`、`.github/workflows/windows.yml` 中的 `TRELLIS_UPDATE_SERVER` / `--update-server`。
6. **单测、文档与规范同步**
   - 扩充 `packages/server/test/team-client-updates.test.js`（配置校验、管理员权限 403/200、热切换、在线代理 `GET`/`HEAD`/错误映射/清单上限/子路径兼容、连通性测试）。
   - 更新 `.env.example`、`README.md`、`docs/client-auto-update.md`。
   - Phase 3.3 同步更新 `.trellis/spec/desktop/tauri-commands/index.md` 与 `.trellis/spec/backend/desktop-agent-runtime.md`。

## 2. 验证命令

- 服务端单测：
  - `node --test packages/server/test/database.test.js packages/server/test/team-client-updates.test.js packages/server/test/team-subpath-and-proxy.test.js`
  - `yarn test`
- 桌面端 Rust 单测：
  - `yarn test --scope=rust`
- 前端类型检查与构建：
  - `yarn build`
- 静态引用与 CLI 检查：
  - `yarn build --help`
  - `git grep -n "TRELLIS_UPDATE_SERVER\|--update-server" -- ":!.trellis/tasks/archive/*" ":!.trellis/workspace/*"`
- 格式化与 Lint：对改动文件运行 Prettier / ESLint。
- **本地 API E2E（Phase 2.2.1）**：
  - 启动最新本地 Team 服务端 + 本地模拟在线更新源，验证系统管理员 `PATCH /api/admin/client-updates/config` 与 `POST .../test`、非管理员 `403`、免登录拉取 `/client-updates/latest.json` 与 `.zip`（核对响应头与内容）、清空恢复本地目录热切换，并输出 `.trellis/tasks/11-30-client-updates-source-unification/api-e2e-report.md`。

## 3. 风险点与回滚

- **风险点**：
  1. 数据库升级到 v19 时需同步检查 `packages/server/test/database*.test.js` 中对版本号和表名的硬编码断言；
  2. 在线代理流式转发需妥善处理上游异常与客户端中途断开，避免未捕获异常或泄漏连接。
- **回滚点**：管理页面一键「恢复本地目录」即可实时切回本地模式；代码层可整体 revert。
