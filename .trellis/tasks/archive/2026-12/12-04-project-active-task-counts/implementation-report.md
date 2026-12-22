# Implementation Report

## 执行方式与范围

用户明确要求 inline、不使用子智能体；先前子智能体句柄均返回 not_found，产品代码由主会话完成。任务处于 in_progress，最新用户批准覆盖项目/分支数字、零隐藏、完整名称、图标避让和统一保存开关。

- server query-helpers/query/task-space-index：提取既有基线副本谓词供查询和批量统计共享，返回项目/分支 Map。
- gitless-board-service：两份 status 项目数组加入 activeTaskCount 与 boardActiveTaskCount，复用现有 ETag/刷新。
- web api/types/useBoard/project-task-counts：数据边界区分零/未知，不读取任务分页长度或旧 raw 分支字段。
- ProjectEntry/ProjectNameButton：首行名称+数字、次行状态+按钮，完整 Tooltip；零/关闭不留占位。
- PreferencesDialog/AppearanceProvider/appearance helpers：默认开启、两层统一控制、本机保存、恢复默认与旧 native 回退。
- desktop appearance/main 与 headless bridge：可选 bool，默认 true，省略保存保留原值，非法新配置不破坏其它偏好。
- tests：节点行为覆盖、HTTP 合同、105 条分页、权限/空间生命周期、数字守卫、Rust round trip。

## 验证结果

- `yarn test`：932 项，906 pass，26 skip，0 fail（research/full-tests.log）。
- 定向 server/web 33/33，通过；TypeScript、web lint、Web 与 desktop-ui 构建通过。现有 lint/构建 warning 未作为失败；未添加抑制。
- Rust appearance 测试 1/1；desktop 与 headless debug build、headless no-default-features check 通过。
- 本机 API E2E、真实 WebView2 与 Tabbit UI 已完成，详见 api-e2e-report.md、e2e-report.md。

## 实施中修复

提取 SQL 谓词时查询的另一个位置仍需 stableTaskIdSql，定向回归发现漏 import 后补回。105 任务夹具按单目录/虚拟时钟上传，遵守快照批次和限流契约。权限测试依照实际项目团队访问关系撤销，不改既有授权政策。

## 限制

数量以服务端索引为准；旧服务器字段缺失显示未知。部分按钮最大密度通过真实组件夹具验证，未在个人生产仓库执行上传/解绑。未发布或部署。
