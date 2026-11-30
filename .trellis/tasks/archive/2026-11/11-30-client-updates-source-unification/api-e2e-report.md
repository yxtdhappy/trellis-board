# 本地 API E2E 验证报告

- **验证时间**：2026-11-30
- **验证目标**：最新本地 `packages/server/index.js`（Team 模式，`PORT=14398`，隔离外部数据目录与本地更新目录）+ 本地模拟在线更新源（`http://127.0.0.1:57177/comm-fat/weint-spec-board`）
- **总体结果**：PASS

## 验证场景与证据链

| 场景 | 请求 | 响应与落库/副作用结果 | 结论 |
| --- | --- | --- | --- |
| 非系统管理员权限拦截 | `GET /api/admin/client-updates/config`（普通用户 `e2emember` Cookie） | 返回 `403` | PASS |
| 默认配置读取 | `GET /api/admin/client-updates/config`（系统管理员 `e2eadmin` Cookie） | 返回 `200`，`config.mode = "local"` | PASS |
| 在线更新源连通性测试 | `POST /api/admin/client-updates/config/test`（`upstreamUrl = http://127.0.0.1:57177/comm-fat/weint-spec-board`） | 返回 `200`，`result.ok = true`、`result.version = "0.9.0"` | PASS |
| 热切换至在线更新源 | `PATCH /api/admin/client-updates/config`（`upstreamUrl = http://127.0.0.1:57177/comm-fat/weint-spec-board`） | 返回 `200`，`config.mode = "remote"`，落库 `system_client_updates_config` | PASS |
| 免登录代理 `latest.json` | `GET /client-updates/latest.json`（无 Cookie） | 返回 `200`，`cache-control: no-store, no-cache, must-revalidate`，正文与上游一致 | PASS |
| 免登录流式代理 `.zip` | `GET /client-updates/TrellisBoard_0.9.0_x64-portable.zip`（无 Cookie） | 返回 `200`，下载字节 SHA-256 与上游完全一致 | PASS |
| 热切回本地目录托管 | `PATCH /api/admin/client-updates/config`（`upstreamUrl = ""`）后请求 `GET /client-updates/latest.json` | 返回 `200`，`config.mode = "local"`，免登录读取切回本地 `v0.5.18` 清单 | PASS |

## 服务端启动日志片段

```text
已自动初始化系统管理员 {
  userId: 'e0c6e0b7-6e68-4391-aee7-0b16c56fd17f',
  username: 'e2eadmin',
  mustChangePassword: true
}
```
