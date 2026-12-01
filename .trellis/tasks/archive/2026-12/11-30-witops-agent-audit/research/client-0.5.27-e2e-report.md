# Trellis Board 0.5.27 实机 Agent E2E

执行时间：2026-12-01 11:27-11:28（Asia/Shanghai）

## 环境

| 项 | 实际值 |
| --- | --- |
| 客户端进程 | `trellis-board-client` PID 33292 |
| 客户端文件版本 | `0.5.27` |
| 安装路径 | 目录名仍为 `TrellisBoard_0.5.26_x64-portable` |
| 插件 | `witops-core 2.2.0`，已启用 |
| Agent skill | `witops-workitem`，Codex/Claude Code/OpenCode 等 9 个目标为 `unchanged` |
| WitOps 账号 | 用户 ID 161，面板重新登录成功 |

## 通过项

| # | 请求 | 结果 |
| --- | --- | --- |
| 1 | Agent `status` | 插件 ready、WitOps authenticated，任务/Bug 能力为 true，需求创建能力为 false |
| 2 | 读取产品需求 `R37097` | 返回产品 1285、模块 4588、迭代 947、指派人 161 |
| 3 | 读取项目需求 `R37095` | 返回项目 752、模块 2273、迭代 728、指派人 161 |
| 4 | 创建产品任务 | `T174350`，状态“待处理”，详情回读通过 |
| 5 | 创建项目 Bug | `B73020`，状态“待确认”，详情回读通过 |
| 6 | 查询操作结果 | 两个幂等键均为 `completed`，返回编号与创建结果一致 |
| 7 | 客户端审计上传 | 创建和结果请求均记录“审计上传完成”，本地待传队列为 0 |

创建请求与结果：

| 类型 | 需求 | 编号 | 请求 ID | 幂等键 |
| --- | --- | --- | --- | --- |
| 产品任务 | `R37097` | `T174350` | `4f6da7ae-ba15-4d77-a8ad-3198c81e7d2f` | `sha256:818121fc1520978bcd4a9588f29327331471038b` |
| 项目 Bug | `R37095` | `B73020` | `c98c5498-7a55-4eba-af10-6ea4e8b6abda` | `sha256:573eff363dcbf46e3294ef444a6820e7c3c9da84` |

## 问题与未验证项

- 登录前 `/agent/status` 仍返回 `authenticated=true`，但真实读取需求返回 `WITOPS_NOT_LOGGED_IN`。状态路由目前以本地 token 状态判断，未先做上游会话校验，存在登录状态误报。
- 测试期间 Team Board `http://spec-board.weintdata.cn` 随后返回 502，无法通过管理员审计接口回读本轮事件。客户端日志已记录审计上传成功，本地队列为 0，但服务端持久化结果本轮未完成独立回读。
- 未验证需求创建，因为产品能力和 Agent API 均明确不支持。

## 清理

- WitOps 测试记录按用户授权保留。
- 未创建或归档本地 Trellis 任务。
