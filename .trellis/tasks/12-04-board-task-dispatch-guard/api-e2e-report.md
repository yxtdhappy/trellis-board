---
mode: local-in-process-http
agent: main-session
session: 01a23992-cae8-771e-8858-ccb308a99b93
commit: ''
---

# API E2E — POST /api/tasks 与取消命令

本任务改的是 Team 服务端的任务命令契约，属于 `fullstack` 的后端接口部分，需要一轮本地 API E2E。
本地仓库的既有做法是在 `packages/server/test/team-gitless-http.test.js` 里用 `createTeamRuntime`
起真实 runtime + 真实 HTTP 路由（`request(runtime, path, { method, cookie, body })`），不额外起端口。
本轮沿用同一入口，断言都基于真实请求/响应。

## 场景 1：缺 projectId 建任务

- 请求：`POST /api/tasks`，body `{ taskSpaceId, assigneeUserId, title: '缺少项目', priority: 'P2', slug: 'missing-project', idempotencyKey: 'missing-project' }`
- 期望：400，错误信息包含「创建任务必须声明 projectId」，且 `sync_task_command`、`sync_task` 计数不变
- 结果：**pass**

## 场景 2：projectId 与任务空间项目不一致

- 请求：`POST /api/tasks`，body 同上但 `projectId: 'another-project'`
- 期望：400，错误信息包含「任务空间不属于该项目」
- 结果：**pass**，两个计数同样不变

## 场景 3：projectId 正确时正常建任务

- 请求：`POST /api/tasks`，`projectId: attached.body.project.id`
- 期望：202，命令 `pending`，`sync_task.materialization_state='pending'`，看板查询能查到该 pending 卡片
- 结果：**pass**（原有断言保持不变，说明护栏没有误伤正常路径）

## 场景 4：取消未交付的建任务命令

- 入口：服务层 `commands.cancel(actor, operationId)`（HTTP 取消路由只是薄封装，行为由同一函数决定）
- 期望：命令状态 `cancelled`；`sync_task` 中该 `execution_task_key` 行被删除；`onTaskControlChanged`
  与 `notifyTaskControlChanged` 各触发一次刷新
- 结果：**pass**（`test/team-task-commands.test.js` 新增用例）

## 场景 5：已物化的任务不被取消删除

- 前置：把 `sync_task.materialization_state` 置为 `materialized` 后再 `cancel`
- 期望：命令 `cancelled`，任务行保留
- 结果：**pass**

## 复跑命令

```bash
cd packages/server
node --test test/team-gitless-http.test.js test/team-task-commands.test.js
```

输出：`team-gitless-http` 6/6 pass，`team-task-commands` 15/15 pass。
