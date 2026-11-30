# PRD：服务端统一托管客户端更新源（管理员页面配置）并移除构建期更新地址

## 1. 目标与价值

将桌面客户端（Tauri）自动更新的上游存储配置完全收口到 Team 服务端，并通过系统管理员界面热配置：

1. **客户端极简化**：移除构建期环境变量 `TRELLIS_UPDATE_SERVER` 及其 CLI 参数 `--update-server`，所有正式打包客户端统一向当前连接的 Team 服务端 `<serverUrl>/client-updates` 检查与下载更新，更换更新存储无需重新编译客户端或发过渡版本。
2. **服务端多源可视化热配置**：Team 服务端 `/client-updates/*` 保持既有免登录只读契约不变，默认从本地/挂载目录读取（`TRELLIS_CLIENT_UPDATES_DIR`）；系统管理员可在团队管理后台页面直接配置在线更新源地址（如 MinIO OSS 匿名只读前缀 `http://oss.weintdata.cn:9000/comm-fat/weint-spec-board`），保存后**立即热生效（无需重启服务端）**，清空即恢复本地目录模式。

## 2. 现状与已确认事实

- 客户端当前在 `packages/desktop/src-tauri/src/update.rs` 中以 `option_env!("TRELLIS_UPDATE_SERVER")` 作为最高优先级更新源，`packages/desktop/src-tauri/build.rs`、`scripts/build.mjs`、`scripts/lib/env-schema.mjs` 与 `.github/workflows/windows.yml` 均引用了该变量。
- Team 服务端已在 `packages/server/team/http/client-updates.js` 中实现免登录只读端点 `GET`/`HEAD /client-updates/latest.json` 与 `/client-updates/<file>.zip`，目前仅支持从本地目录 `clientUpdatesDir`（默认 `<TRELLIS_BOARD_DATA_DIR>/client-updates`，可由 `TRELLIS_CLIENT_UPDATES_DIR` 覆盖）读取文件。
- 团队管理后台（`packages/web/src/pages/admin/AdminPage.tsx` 与 `packages/server/team/http/routes/admin.js`）已有成熟的系统管理员专属能力（`systemAdmin` 可见 Tab + 后端 `requireAdmin(actor)` + SQLite 单行配置表 + 审计日志）。
- 内网 MinIO 实测结果（2026-11-30）：`comm` 账号无新建 bucket 权限，已在既有 `comm-fat` 桶成功配置前缀 `weint-spec-board/` 的 `readonly` 匿名规则，匿名请求 `http://oss.weintdata.cn:9000/comm-fat/weint-spec-board/latest.json` 返回 `404`（可读、待上传文件），桶内其他路径仍返回 `403`。

## 3. 需求范围（In Scope）

### R1. 移除客户端构建期更新源 `TRELLIS_UPDATE_SERVER`

- 移除 `packages/desktop/src-tauri/build.rs` 中的 `cargo:rerun-if-env-changed=TRELLIS_UPDATE_SERVER`。
- 移除 `packages/desktop/src-tauri/src/update.rs` 中的 `UPDATE_SERVER`、`compile_base`、`configured_base()`、`resolve_effective_base()`；`UpdateManager` 仅保留运行时基于当前连接 Team 服务端派生的 `runtime_base`（`<serverUrl>/client-updates`，保留合法子路径并剥离末尾页面文件名）。
- 移除 `scripts/lib/env-schema.mjs`、`scripts/build.mjs`、`.github/workflows/windows.yml` 中的 `TRELLIS_UPDATE_SERVER` / `--update-server` 定义与传递。
- 更新 Rust 单测（`packages/desktop/src-tauri/src/update/tests.rs`），验证仅基于 `runtime_base` 的更新源派生与清单拉取逻辑。

### R2. 服务端客户端更新源持久化与系统管理员 API

- 在 SQLite 新增系统级单行配置表 `system_client_updates_config`（数据库 schema v19），持久化在线更新源地址 `upstream_url`（默认空字符串，表示使用本地挂载目录）、`updated_by_user_id`、`updated_at`。
- 不再新增 `TRELLIS_CLIENT_UPDATES_URL` 环境变量，避免环境变量与页面配置产生优先级冲突；本地目录仍沿用 `TRELLIS_CLIENT_UPDATES_DIR`（默认 `<TRELLIS_BOARD_DATA_DIR>/client-updates`）。
- 在 `packages/server/team/http/routes/admin.js` 新增仅系统管理员可访问（`requireAdmin(actor)`，非系统管理员返回 `403`）的接口：
  - `GET /api/admin/client-updates/config`：返回当前生效模式（`local` | `remote`）、`upstreamUrl`、本地托管目录路径 `localDir`、最近更新时间与操作人。
  - `PATCH /api/admin/client-updates/config`：更新 `upstreamUrl`（传空字符串恢复本地目录），严格校验 URL 合法性（仅允许 `http://`/`https://`，禁止凭据 `user:pass@`、query `?`、hash `#`、反斜杠与 `..` 路径段，自动归一化末尾 `/`），落库并记录审计日志 `client_updates_config_updated`，**立即热生效**。
  - `POST /api/admin/client-updates/config/test`：测试指定或当前在线更新源连通性，由服务端请求 `<upstreamUrl>/latest.json`（限制 64 KiB 并校验合法清单 JSON），返回连通结果、HTTP 状态码、检测到的版本号或明确失败原因。

### R3. 服务端 `/client-updates` 双源托管与透明流式代理

- 保持 `/client-updates/*` 免登录只读契约不变：仅允许 `GET`/`HEAD`（其余 `405`），仅允许单段白名单文件名 `latest.json` 与 `[A-Za-z0-9._-]+\.zip`（非法路径/编码在读取本地或请求上游前即返回 `400`/`404`）。
- 每次请求动态读取当前更新源配置：
  - **本地目录模式（`upstreamUrl` 为空）**：沿用既有 `clientUpdatesDir` 本地读取与符号链接防逃逸逻辑。
  - **在线代理模式（`upstreamUrl` 非空）**：服务端透明流式代理 `GET`/`HEAD <upstreamUrl>/<fileName>`：
    - `latest.json`：强制 `content-type: application/json; charset=utf-8`、`cache-control: no-store, no-cache, must-revalidate`，限制响应体不超过 64 KiB，超限返回 `502`。
    - `.zip`：流式透传 body（不整包缓存在内存），设置 `content-type: application/zip`、`cache-control: public, max-age=86400`、`content-disposition: attachment; filename="..."` 并透传合法 `content-length`；客户端断连时通过 `AbortController` 立即中止上游下载。
    - 上游错误映射：上游 `404` 返回 `404`；上游非 `200`/网络失败返回 `502`；超时返回 `504`。

### R4. 仅系统管理员可见的管理页面配置

- 在团队管理后台 `packages/web/src/pages/admin/AdminPage.tsx` 新增系统管理员专属 Tab：**「客户端更新」**（`id: 'client-updates'`，仅 `systemAdmin === true` 时展示，普通成员与团队/项目负责人不可见）。
- 新增前端模块 `packages/web/src/api/admin/client-updates.ts` 与 `packages/web/src/features/admin/ClientUpdatesTab.tsx`：
  - 展示当前生效模式（「本地目录」或「在线地址」）及服务端本地托管目录路径；
  - 提供「在线更新源地址」输入框（支持留空恢复本地目录，附 MinIO 示例提示 `http://oss.weintdata.cn:9000/comm-fat/weint-spec-board`）；
  - 提供「测试连接」「保存配置」「恢复本地目录」操作与清晰反馈提示；
  - 展示最近修改时间与操作人。

### R5. 文档与规范同步

- 更新 `.env.example`、`README.md`、`docs/client-auto-update.md`：移除 `TRELLIS_UPDATE_SERVER` / `--update-server`，补充管理后台「客户端更新」配置说明及 MinIO `comm-fat/weint-spec-board/` 接入步骤。
- 完成后同步更新 `.trellis/spec/desktop/tauri-commands/index.md` 与 `.trellis/spec/backend/desktop-agent-runtime.md`。

## 4. 非目标（Out of Scope）

- 不在服务端内置私有 S3/MinIO AWS SigV4 签名或账号密码托管（在线源以匿名只读 HTTP/HTTPS 地址为前提）。
- 不新增 `TRELLIS_CLIENT_UPDATES_URL` 环境变量（完全由管理员页面配置热生效）。
- 不修改客户端更新清单 `latest.json` 的 JSON 字段协议、SHA-256 校验与 ZIP 替换重启逻辑。

## 5. 验收标准（Acceptance Criteria）

1. **构建期配置彻底移除**：
   - 全仓库（不含归档与日志）不再存在 `TRELLIS_UPDATE_SERVER` 与 `--update-server` 的有效引用；`yarn build --help` 不再出现 `--update-server`；`yarn test --scope=rust` 通过。
2. **管理员权限与页面配置**：
   - 非系统管理员账号（普通成员、团队管理员/项目负责人）在管理页面看不到「客户端更新」Tab，且直接调用 `/api/admin/client-updates/config` 及 `/test` 返回 `403`。
   - 系统管理员在页面配置合法在线源后保存，无需重启服务端即刻生效，审计日志记录变更；点击「测试连接」可反馈连通结果；清空并恢复本地目录后即刻切回本地模式。
3. **服务端双源 `/client-updates` 行为**：
   - 本地目录默认模式不回归（`team-client-updates.test.js`、`team-subpath-and-proxy.test.js` 全绿）。
   - 在线代理模式单测覆盖：`GET`/`HEAD` 代理 `latest.json`（含 `no-store` 与 64 KiB 上限）与 `.zip`（流式与 `content-length`/`content-disposition`）、路径穿越前置拦截、上游 `404`/`500`/超时映射、子路径 `TRELLIS_BOARD_BASE_PATH` 兼容与动态切换热生效。
4. **本地 API E2E 与质量门禁**：
   - 完成本地 API E2E 验证（含系统管理员配置在线源、非管理员 403 拦截、测试连接、免登录拉取 `/client-updates/latest.json` 与 `.zip`、切回本地目录），并写入 `{TASK_DIR}/api-e2e-report.md`。
   - Node 测试、Rust 测试、前端类型检查/构建、格式化与 Lint 全部通过。
