# 技术设计：服务端统一托管客户端更新源（管理员页面配置）并移除构建期更新地址

## 1. 架构与数据流

```
系统管理员（AdminPage「客户端更新」Tab，仅 systemAdmin 可见）
  │  GET / PATCH / POST /api/admin/client-updates/config[/test]
  ▼
SQLite: system_client_updates_config (id = 1, upstream_url)
  ▲  每次请求实时读取（零重启热生效）
  │
Team 服务端免登录端点 /client-updates/*
  ├─ 共享前置校验：仅 GET/HEAD + 单段白名单文件名（latest.json | *.zip）
  ├─ upstream_url == ""  → 本地目录模式（TRELLIS_CLIENT_UPDATES_DIR || <dataDir>/client-updates）
  └─ upstream_url != ""  → 在线透明流式代理（GET/HEAD <upstream_url>/<fileName>）
  ▲
Tauri 客户端（已移除 TRELLIS_UPDATE_SERVER）
  └─ 启动/登录后统一派生 <serverUrl>/client-updates
```

### 关键设计取舍

1. **页面持久化配置（不引入额外环境变量）**：配置完全存储在 SQLite `system_client_updates_config`，管理员修改后立即热生效，不存在“环境变量与页面配置谁覆盖谁”的运维困惑。
2. **服务端透明流式代理（而非 302 重定向）**：
   - MinIO（`oss.weintdata.cn:9000`）仅公司内网可达；通过 Team 服务端流式代理，外网/VPN 经反代访问看板的客户端也可无感更新。
   - 服务端统一强制 `latest.json` 禁缓存（`no-store`）与 64 KiB 上限，`.zip` 使用 `Readable.fromWeb(upstream.body).pipe(response)` 流式透传，断连时 `AbortController.abort()` 立即释放上游连接。

## 2. 数据库 Schema（v19）

新增 `packages/server/database-sql/v19.js`，并在 `packages/server/database-migrations.js` 与 `packages/server/database.js` 升级到 `DATABASE_SCHEMA_VERSION = 19`：

```sql
CREATE TABLE IF NOT EXISTS system_client_updates_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  upstream_url TEXT NOT NULL DEFAULT '',
  updated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL
);
```

迁移函数 `ensureV19Schema(db)` 建表并 `INSERT OR IGNORE INTO system_client_updates_config(id, upstream_url, updated_by_user_id, updated_at) VALUES (1, '', NULL, ?)`，保证旧库升级与新库初始化均存在默认单行记录。

## 3. 服务端模块设计

### 3.1 更新源配置服务（`packages/server/team/client-updates-config.js`）

- `normalizeClientUpdatesUrl(raw)`：
  - `null` / `undefined` / 纯空白 → 返回 `''`；
  - 非空时解析 `new URL(trimmed)`：仅允许 `http:` / `https:`，禁止 `username`/`password`/`search`/`hash`、反斜杠 `\`、重复斜杠 `//`、控制字符、以及 `.`/`..` 路径段；去除末尾多余 `/` 返回规范化地址；非法时抛出 `teamError(400, ERROR_CODES.INVALID_INPUT, ...)`。
- `createClientUpdatesConfigService({ db, clientUpdatesDir, fetchImpl })`：
  - `getConfig()`：查询 `system_client_updates_config`（左连 `users` 获取 `updatedBy`），返回：
    ```json
    {
      "mode": "local | remote",
      "upstreamUrl": "",
      "localDir": "<resolvedClientUpdatesDir>",
      "updatedAt": "...",
      "updatedBy": { "id": "...", "username": "...", "displayName": "..." } | null
    }
    ```
  - `getUpstreamUrl()`：轻量读取当前 `upstream_url` 供 `/client-updates/*` 每次请求使用。
  - `updateConfig(actor, { upstreamUrl })`：校验并规范化 URL，事务内更新单行配置并写审计事件 `client_updates_config_updated`，返回最新 `getConfig()`。
  - `testConnection({ upstreamUrl })`：对传入值（若省略则使用当前已保存值）校验非空后，向 `<normalized>/latest.json` 发 `GET`（超时 10s、限制 64 KiB），校验返回合法 JSON 且包含 `version`/`file`/`sha256`/`size`，返回 `{ ok, upstreamUrl, status, version, file, error }`。

### 3.2 管理员路由（`packages/server/team/http/routes/admin.js`）

全部使用 `requireAdmin(actor)`（仅系统管理员可访问，团队管理员/项目负责人/普通用户返回 `403`）：
- `GET /api/admin/client-updates/config` → `200 { config }`
- `PATCH /api/admin/client-updates/config` → `200 { config }`
- `POST /api/admin/client-updates/config/test` → `200 { result }`

### 3.3 服务端 `/client-updates` 处理器（`packages/server/team/http/client-updates.js`）

- 签名扩展为 `createClientUpdatesHandler({ clientUpdatesDir, getUpstreamUrl, fetchImpl, manifestTimeoutMs, headersTimeoutMs })`。
- 前置共享校验：方法白名单（`GET`/`HEAD`）→ 路径非根 → `decodeURIComponent` → `isValidSingleSegment` → `resolveUpdateFileSpec`（仅 `latest.json` 与 `*.zip`）。
- 若 `getUpstreamUrl?.()` 为空：走既有本地文件托管分支（`realpathSync` 防逃逸 + `fs.createReadStream`）。
- 若 `getUpstreamUrl?.()` 非空：走在线流式代理分支：
  - 请求 `<upstreamUrl>/<encodeURIComponent(fileName)>`；
  - `latest.json`：15s 超时，流式读取并限额 64 KiB，强制 `content-type: application/json; charset=utf-8` 与 `cache-control: no-store, no-cache, must-revalidate`；
  - `.zip`：30s 响应头超时，透传合法 `content-length`，设置 `content-type: application/zip`、`cache-control: public, max-age=86400`、`content-disposition: attachment; filename="..."`，`GET` 使用 `Readable.fromWeb(upstream.body).pipe(response)`，客户端 `close` 时中止上游；
  - 错误映射：上游 `404` → `404`；超时 → `504`；上游其他非 `200` / 网络异常 / 清单超限 → `502`。
- `packages/server/team/http.js` 中改为 `await serveClientUpdates(request, response, url)`，并注入 `clientUpdatesConfig` 服务到 `admin` 路由与 `createClientUpdatesHandler`。

## 4. 前端管理页设计（`packages/web/`）

- `packages/web/src/api/admin/types.ts`：`AdminView` 增加 `'client-updates'`；新增 `ClientUpdatesConfig`、`ClientUpdatesTestResult` 类型。
- `packages/web/src/api/admin/client-updates.ts` & `packages/web/src/api/admin.ts`：封装 `fetchClientUpdatesConfig`、`updateClientUpdatesConfig`、`testClientUpdatesConfig`。
- `packages/web/src/pages/admin/AdminPage.tsx`：
  - `VIEWS` 新增 `{ id: 'client-updates', label: '客户端更新', subtitle: '配置桌面客户端自动更新源，默认使用服务端本地目录，可热切换至 MinIO OSS 等在线地址。', adminOnly: true }`；
  - `visibleViews` 过滤条件将 `'client-updates'` 纳入 `systemAdmin` 专属集合（与 `users`、`teams`、`archive-sync` 一致）。
- `packages/web/src/features/admin/ClientUpdatesTab.tsx`：
  - 使用项目既有 shadcn/ui 组件（`Card`、`Input`、`Button`、`Badge`、`Alert`、`Skeleton`）与 `toast`；
  - 展示当前模式徽标、本地托管目录路径、最近更新信息；
  - 表单支持输入在线更新源 URL、点击「测试连接」预览连通性与检测到的版本号、点击「保存配置」热生效、点击「恢复本地目录」清空并保存。

## 5. 客户端与构建脚本清理

- `packages/desktop/src-tauri/build.rs`：删除 `cargo:rerun-if-env-changed=TRELLIS_UPDATE_SERVER`。
- `packages/desktop/src-tauri/src/update.rs`：删除 `UPDATE_SERVER`、`compile_base`、`configured_base()`、`resolve_effective_base()`，统一使用 `runtime_base`。
- `packages/desktop/src-tauri/src/update/tests.rs`：移除编译期覆盖用例，保留运行时派生与拉取测试。
- `scripts/lib/env-schema.mjs`、`scripts/build.mjs`、`.github/workflows/windows.yml`：移除 `TRELLIS_UPDATE_SERVER` / `--update-server`。

## 6. 兼容性与回滚

- 旧库自动执行 v19 迁移并写入默认空 `upstream_url`，100% 保持原本地目录模式。
- 管理员在页面点击「恢复本地目录」即可秒级回退到本地托管模式，无需重启服务端。
