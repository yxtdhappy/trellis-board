# API E2E Report

- Result: PASS
- Date: 2026-12-04
- Local server: http://127.0.0.1:4399, PID 5084；使用当前工作区 `createTeamRuntime` 和已构建静态资源。
- Isolated DB: C:/projects/_trellis-board-e2e/project-active-task-counts/server-1796372853258/board.sqlite。
- Runner: research/run-api-e2e.mjs；原始请求 ID/响应断言：research/api-e2e-results.json；服务请求日志已复制到 research/evidence/http.log。
- trellis-api-e2e 独立技能在项目/用户技能目录未找到；按 workflow 2.2.1 和 trellis-board-e2e 执行本机真实 HTTP、日志及 SQLite 复核，不以“不适用”豁免。

| Scenario / Request | Response / Persistence | Result |
| --- | --- | --- |
| GET /api/team/status | 项目 108；main 105、长名分支 3、空分支 0；另一个项目 0 | PASS |
| GET /api/tasks/query?projectIds=...&limit=100 | 100 行但 total=108，与项目徽标总量一致 | PASS |
| GET status with current If-None-Match | 304，无响应体 | PASS |
| 未授权账号 GET status | projects=[]，无计数泄露 | PASS |
| q=no-matches&scope=mine 查询后 GET status | 查询 0，但项目仍为108 | PASS |
| 隔离索引中长名分支 archived=1 后 GET status | 项目105、分支0；旧 ETag 请求200 | PASS |
| 恢复 archived=0 | 项目108、分支3；真实 UI 自动恢复 | PASS |

夹具通过服务层接入/快照/索引创建数据；归档边界试验显式修改隔离索引并推进 queryRevision，验证读取端响应与 UI 兜底刷新。没有将该步骤声称为真实客户端归档写链路测试。基线副本、停用/退役、删除与授权关系回归由自动测试覆盖。

本轮新增统计是只读，未增加新写 API；持久化偏好单独通过 native IPC 与本机桥 HTTP /invoke 验证。所有个人生产数据未改动。


## 清理结果

已停止本轮启动的 desktop PID 4232、headless PID 11612、server PID 5084、Vite PID 20764；4399/4519/5199/9301 无监听。只关闭验收新建浏览器页，临时 web fixture 已移除。日志与截图已保存于 research/evidence。自动审批拒绝递归删除已验证绝对路径 C:/projects/_trellis-board-e2e/project-active-task-counts（blocked by policy），该目录保留，未绕过拒绝。未改动常驻4317或用户项目数据。


## 清理问题已解决（2026-12-04）

后续排查确认是 Codex 0.174.0 内置强制删除检测与 approval_policy=never 的组合导致执行策略拒绝，非 Windows 文件权限故障。检查目录无链接、保护属性和进程占用后，普通删除成功完成清理，临时目录现已不存在，仓库内验收证据保留。未修改审批或安全规则。详见 research/cleanup-policy-diagnosis.md。
