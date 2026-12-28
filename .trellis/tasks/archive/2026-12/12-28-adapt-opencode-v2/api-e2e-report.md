# API E2E Report: `12-28-adapt-opencode-v2`

- **Task**: `.trellis/tasks/12-28-adapt-opencode-v2`
- **Date**: 2026-12-28
- **Status**: `not applicable`（无新增/变更 HTTP API 契约；模板归档下载路由因环境缺少 `node_modules` 待依赖安装后复跑集成测试）

## Scope Assessment

本次 OpenCode 2.0 适配未新增或修改任何服务端 HTTP 接口、请求参数或响应结构：

1. 主要改动位于 `trellis-kit/`（OpenCode 2.0 插件、工具库、Agent 模板、`package.json`、`manifest.json`、`registry.json`）、`.trellis/scripts/common/`（`active_task.py`、`cli_adapter.py`）与桌面本机插件 `plugins/acp-dispatch/server/services/`。
2. 服务端既有的工作区模板下载路由 `GET /api/teams/:teamId/workspace-template` 与 `GET /api/teams/:teamId/workspace-template/manifest`（`packages/server/team/http/routes/workspace-template.js`）本身代码未改动；仅更新了其托管的静态模板归档 `packages/server/templates/workspace/workspace-template.zip`、`manifest.json`（升至 `0.6.16-template-3`）与 `README.md`。

## Verification Performed

- 离线完整性校验：使用 Python 解析 `workspace-template.zip` 与 `manifest.json`，逐条核对 archive SHA-256、字节大小、条目数、162 个文件哈希及归档内 `.opencode/{plugins,lib,agents,package.json}` 为 V2 内容（通过）。
- OpenCode `v2.6.7` 真机冒烟：在 `/tmp` 执行 `trellis-kit/apply.py --platform opencode` 后调用 `opencode --standalone --print-logs --log-level warn debug agents`，确认 3 个插件无报错加载且 3 个 `trellis-*` 子代理以原生 V2 `permissions` 解析（通过）。
- **环境阻塞项**：当前工作区未安装 `node_modules` 与 `.yarn/cache`（`yarn` 不在 PATH，`node .yarn/releases/yarn-3.5.0.cjs test` 报 `Couldn't find the node_modules state file`），因此依赖 workspace/npm 包的 `packages/server/test/team-workspace-template.test.js`（真实 HTTP + SQLite 端到端）、`plugins/acp-dispatch/test/index.test.js` 与 `yarn test` 暂无法在本机直接执行。需在安装依赖的环境补跑上述测试以完成最终 HTTP 层闭环。
