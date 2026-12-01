# 根目录 Markdown 产物 API E2E 报告

## 结论

PASS。任务详情接口能够返回任务根目录中的全部直接 Markdown，`api-e2e-report.md`
可作为 E2E 回退来源，并驱动“真实验证”阶段完成。

## 测试拓扑

| 层 | 地址 / 进程 | 说明 |
| --- | --- | --- |
| 看板服务端 | `http://127.0.0.1:4399`，PID `38872` | 本工作区最新源码启动的隔离 Team 服务 |
| 前端 | `http://127.0.0.1:5201`，PID `20220` | 本工作区最新 Vite 源码，代理 `/api` 到 4399 |
| 数据目录 | `C:\projects\_trellis-board-e2e\markdown-task-artifacts\server-data` | 独立 SQLite，不连接默认或远端看板数据 |
| 测试任务 | `mdp-backend-service/.trellis/tasks/12-01-data-service-01-category` | 上传实际任务根目录 Markdown，并增加隔离用 `notes.md` |
| HEAD | `b577cb46cc3eb2c8a4d8ae87ce08125cdf20e2c5` | 变更基于 `main` 工作区 |

## 请求与响应

- 通过已登录浏览器上下文调用 `POST /api/task`。
- 请求定位 `taskSpaceId=52932df1-e7ef-4b48-b0ee-f12a11050d04`：
  - `projectId=52932df1-e7ef-4b48-b0ee-f12a11050d04`
  - `taskPath=.trellis/tasks/12-01-data-service-01-category`
- HTTP 状态：`200`。
- `artifacts.markdownFiles` 返回：
  `api-e2e-report.md`、`check-report.md`、`design.md`、`implement.md`、
  `implementation-report.md`、`notes.md`、`prd.md`。
- `artifacts.e2eReport.path` 指向 `api-e2e-report.md`。
- `artifacts.e2eReport.content` 包含 `PASS` 证据。
- `stages[id=e2e].complete=true`，来源为 `e2e-report`。

原始结果见
[`research/e2e-evidence/api-task-result.json`](research/e2e-evidence/api-task-result.json)。

## 服务端日志

`http://127.0.0.1:4399/api/health` 返回：

```json
{"status":"ok","mode":"team","processId":38872,"serverStartedAt":"2026-12-01T13:08:39.019Z","version":"0.5.27"}
```

任务快照首次投影记录：

```text
mode: full
targetRevision: 1
scannedTaskCount: 1
contentRowsRead: 8
result: committed
taskCount: 1
changedIndexCount: 1
```

服务端未出现扫描或详情接口异常；示例 Git 远端不可访问产生的归档同步失败与本次任务详情 API 无关，
且发生在独立临时任务空间中。

## 验证层级

- 契约级：PASS，`markdownFiles`、`e2eReport` 和阶段字段符合设计。
- 持久化级：PASS，快照上传后 Team 物化扫描从 SQLite 文件行重建任务详情。
- 副作用级：PASS，`notes.md` 只存在于隔离任务空间，没有写入实际 `mdp-backend-service` 工作区。

## 未覆盖

- 未调用真实 `mdp-backend-service` 业务接口；本任务变更点是看板任务扫描和详情契约。
- 未使用默认或远端看板数据库，避免污染用户现有数据。

## 清理

- 已关闭隔离 Team 服务 PID `38872` 和 Vite PID `20220`，确认 4399/5201 端口释放。
- 已删除 `C:\projects\_trellis-board-e2e\markdown-task-artifacts` 下的临时数据库、快照和测试脚本。
- 证据截图和 API 结果副本已保留在任务 `research/e2e-evidence/`。
