# API E2E 验证报告

- **任务**：`12-03-fix-search-text-controlled-assignee`
- **日期**：2026-12-03
- **验证入口**：`node --test packages/server/test/team-gitless-http.test.js`（用例：`GET /api/tasks/query 按负责人搜索可命中受控改派任务与存量滞后索引行`）
- **服务形态**：本地真实启动 `createTeamRuntime` HTTP 服务（绑定 `127.0.0.1` 随机端口 + SQLite 持久化库），通过真实 HTTP 请求与 Session Cookie 调用接口。

## 验证场景与结果

| 场景 | 请求 | 预期 | 实际结果 | 结论 |
| --- | --- | --- | --- | --- |
| 控制面改派负责人后小写搜索 | `GET /api/tasks/query?q=kanyifei&limit=20` | `200`，`total=1`，`assignee=kanyifei` | `200`，`total=1`，`assignee=kanyifei` | PASS |
| 控制面改派负责人后大写搜索 | `GET /api/tasks/query?q=KANYIFEI&limit=20` | `200`，`total=1` | `200`，`total=1` | PASS |
| 已被覆盖的旧负责人搜索 | `GET /api/tasks/query?q=alice&limit=20` | `200`，`total=0` | `200`，`total=0` | PASS |
| 存量索引行 `search_text` 滞后时搜索 | `GET /api/tasks/query?q=kanyifei&limit=20` | `200`，`total=1`，`assignee=kanyifei` | `200`，`total=1`，`assignee=kanyifei` | PASS |
| 搜索词含 SQL LIKE 通配符 `%` | `GET /api/tasks/query?q=%25&limit=20` | `200`，`total=0` | `200`，`total=0` | PASS |

## 总体结论

PASS（全部 5 个 HTTP 请求断言通过，耗时 810.8ms）。
