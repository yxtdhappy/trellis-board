# 根目录 Markdown 产物兼容设计

## Architecture

数据流保持现有链路：

```text
任务根目录文件
  -> packages/server/loader.js 扫描与阶段推导
  -> 任务详情 artifacts
  -> packages/web/src/features/board/dialogs/task-detail-artifacts.ts
  -> TaskDetailArtifactsSection / TaskDetailArtifactViewer
```

不新增路由，不改变任务定位逻辑。Team 模式物化任务后继续调用 `scanRepository()`，
因此与本地模式共享同一扫描实现。

## Server Contract

在 `buildTask()` 中一次性读取任务根目录的直接普通文件，并建立文件名映射：

- 固定产物从同一个映射中取值，避免重复读取已知 Markdown。
- `e2eReport` 优先取 `e2e-report.md`，缺失时回退到 `api-e2e-report.md`。
- 新增 `artifacts.markdownFiles`，元素沿用现有 `{ path, content, truncated }` 结构。
- `markdownFiles` 按文件名稳定排序，仅包含任务根目录直接文件。
- `summary.hasE2eReport` 对两种 E2E 文件名都返回 `true`。

该字段只存在于完整任务详情；`toTaskListItem()` 和 `scan-worker` 的列表投影继续移除
`artifacts`，不改变列表载荷边界。

## Cache Invalidation

`taskBaseSignature()` 已读取任务根目录条目。新增一个排序后的根目录 Markdown 签名段，
包含文件名及 `statSignature()`，使新增、修改、删除任意根目录 Markdown 都会触发重新解析。
现有固定文件签名保留，避免改变既有缓存语义。

## Frontend Rendering

`readArtifacts()` 分两步生成列表：

1. 按现有 `ARTIFACTS` 顺序生成固定语义卡片。
2. 将 `artifacts.markdownFiles` 中未被固定卡片路径认领的文件追加为通用 Markdown 卡片。

通用卡片规则：

- label 使用去掉 `.md` 后缀的文件名。
- hint 使用“任务根目录 Markdown 文档”。
- key 使用规范化后的完整路径，避免不同文件同名冲突。
- 路径按 `/` 归一化后去重；对 `api-e2e-report.md` 的双重来源做一次去重。

不修改 `TaskDetailArtifactsSection` 的交互结构，也不复制 Markdown 渲染逻辑。

## Compatibility

- 旧前端忽略 `artifacts.markdownFiles`，固定卡片和阶段推导不受影响。
- 新前端遇到旧服务端时没有 `markdownFiles`，只显示原有固定卡片。
- `SCAN_SCHEMA_VERSION` 不需要升级：列表持久化输出形状未变化，任务详情新增字段为可选增量。
- Team 快照索引本身不持久化详情产物正文；任务详情仍从物化目录扫描，新增字段随详情返回。

## Security And Bounds

- 只读取任务根目录中的普通文件，不跟随子目录或递归遍历。
- 路径由任务定位结果派生，不接受浏览器传入额外文件路径。
- 继续使用 `safeRead()` 和详情正文 40,000 字符上限。

## Trade-offs

- 通用卡片 label 使用文件名而非完整 Markdown 标题，避免为了展示名称额外解析正文。
- 固定语义卡片保留现有优先级，因此任务作者新增同名语义文件时不会改变前端分类。
- 本次不做文件树，根目录约束能覆盖 API E2E 和任务报告需求，同时避免范围膨胀。
