# 设计：witops-core provider 适配

## 映射

- `namespace = witops@prod`（`config.externalNamespace` 可覆盖）。
- `ref`：需求 `requirement:<id>`，缺陷/任务/工单 `workitem:<id>`。
- payload 是展示快照（code/title/url/storyId/storyCode/dueDate/type），不是真源。

## 数据源三态

`config.linksSource`：

- `file`：只读 `task.json.meta.witops`（历史行为，默认）。
- `shadow`：文件事实优先，服务端补 `state`（conflict/reserved）与缺失行。
- `server`：只读服务端 `ctx.external.list`。

## 降级

能力不可用、冲突、超时都不阻断建任务：捕获后写 warn 日志，面板显示「待同步 / 冲突」徽标。

## 测试策略

假 capability 注入，断言 ref 映射、降级 skipped、claim 参数、server/shadow 两种源的行合并与状态补齐。
