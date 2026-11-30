# WitOps Agent 审计 API E2E 报告

执行日期：2026-11-30

## 0. 测试拓扑

| 层 | 地址 / 进程 | 说明 |
| --- | --- | --- |
| 代码版本 | 当前工作区未提交代码 | 真实启动 `createTeamRuntime()` 与 `plugin-host/host.mjs` |
| 本地转发代理 | 不适用 | 无前端/页面参与 |
| Team Board 后端 | `http://127.0.0.1:<临时端口>` | 临时 SQLite；首次启动后停止并原端口重启，用于离线补传 |
| 桌面插件宿主 | `127.0.0.1:<临时端口>` | 启用真实 `witops-core`，使用临时测试设备凭据 |
| 数据库 | 临时 SQLite | 写后通过管理员审计 API 回读；脚本结束后删除临时库 |
| 日志 | `research/audit-e2e-host.log`、`research/audit-e2e-server.log` | 已检查不含测试设备凭据 |

测试入口：`research/audit-e2e.mjs`

## 1. 逐步证据

| # | 请求 | 响应摘要 | 对应日志 / 落库 | 验证层级 | 结论 |
| --- | --- | --- | --- | --- | --- |
| 1 | Agent `GET /agent/status`，`requestId=audit-e2e-online-1` | HTTP 200 | 宿主记录“审计上传完成”，Team Board 出现同 requestId 事件 | 契约级 + 持久化级 | 通过 |
| 2 | `GET /api/admin/audit?requestId=audit-e2e-online-1` | 返回 1 条对应事件；actor user/agent 与设备认证一致 | `audit_event` 回读一致 | 持久化级（已读回） | 通过 |
| 3 | 停止 Team Board 后，Agent `POST /agent/preview`，`requestId=audit-e2e-offline-1` | HTTP 401（本地 WitOps 未登录，属于预期业务失败） | 宿主队列 backlog>=1；停止宿主时上传失败但队列保留 | 契约级 + 持久化级 | 通过 |
| 4 | 重启 Team Board 并重启插件宿主 | 宿主启动后立即补传，队列清零 | Team Board 回读 `audit-e2e-offline-1`，endpoint=`/agent/preview` | 持久化级（已读回） | 通过 |
| 5 | 构造 31 天前、29 天前 WitOps 事件及 31 天前其他 action | retention 返回 `deleted=1` | 仅 31 天前 WitOps 事件被删除，29 天前和其他 action 保留 | 持久化级 | 通过 |
| 6 | 检查 schema 与管理接口 | schema=`20`；按 requestId 查询有效 | 新唯一索引及审计 action 已生效 | 契约级 | 通过 |

证据文件：`research/audit-e2e-evidence.json`

## 2. 结论

- 通过：在线 Agent 调用生成脱敏队列记录并上传到 Team Board。
- 通过：服务端 actor 由设备认证确定，不接受客户端伪造用户字段。
- 通过：按 requestId 查询返回唯一事件；重复上传幂等。
- 通过：复用现有管理员审计权限，普通团队成员访问 `/api/admin/audit` 返回 403。
- 通过：Team Board 不可用时业务响应不被审计上传阻塞，队列持久化；宿主重启后补传成功。
- 通过：队列、日志、接口和数据库路径均未发现测试设备凭据；请求正文、Cookie、Authorization 不进入审计详情。
- 通过：30 天清理只作用于 `witops_agent_api_call`。

预期噪音：

- Team Board 停止期间宿主记录两次 `NETWORK` 上传失败，这是离线补传用例的预期现象。
- 服务端日志出现一次 `ECONNRESET`，发生在测试进程停止连接阶段，不影响审计请求或落库结论。

## 3. 未验证项

- 未向真实 Team 环境上传测试审计；本轮按要求仅验证本地 Team Board。
- 未执行 Windows Tauri 实机 UI 验收；Rust 临时凭据文件接线由代码检查和后续 Cargo 测试覆盖。

## 4. 清理记录

- 临时 Team Board 数据库、插件宿主数据目录、测试设备和临时审计配置均在脚本结束后删除。
- 测试设备凭据为内存/临时测试值，未写入报告或日志；无用户 token 文件需要轮换。
- `research/audit-e2e-*.log` 与证据 JSON 保留作为验收证据。
