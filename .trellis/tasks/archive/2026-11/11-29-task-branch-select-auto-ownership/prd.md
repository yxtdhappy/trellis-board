# 分支选择与本地任务自动归属

## Goal

让 Board 顶部“创建任务”始终允许用户选择任务所属的 Board 分支，并让本地编码 Agent
直接创建的任务在正常 Trellis 流程下自动获得当前 Git 分支归属，不要求 Agent 额外知道
“绑定分支”操作。

## Background

- Board 顶部“创建任务”当前只在项目存在多个 taskSpace 时显示分支选择；单分支直接显示只读空间名。
  见 `packages/web/src/features/board/dialogs/CreateTaskDialog.tsx:224`。
- 运营平台插件创建任务时已经把用户选择映射为 taskSpace，并最终通过服务端创建链路写入对应分支。
- Board 创建命令最终提交 `taskSpaceId`；桌面 Agent 按该绑定调用
  `task.py create --no-start`，随后调用 `task.py set-branch` 写入绑定分支。
  见 `packages/server/team/task-command-service.js:182`、
  `packages/server/team/task-control/tasks.js:46` 和
  `packages/desktop/src-tauri/src/agent/task_command.rs:455`。
- 桌面端已有只读命令 `inspect_associated_project_branches`，可读取已关联仓库的当前检出分支和本地分支列表。
  见 `packages/desktop/src-tauri/src/agent/branch_inspect.rs:10`。
- 本地 Agent 正常执行 `task.py start` 时会自动把当前检出分支写入 `task.json.branch`。
  见 `.trellis/scripts/task.py:108`。
- 当前任务归属门禁只会在服务端存在唯一主张、单次 occurrence，或项目只有一个 taskSpace 时，
  自动补齐空分支；多分支项目中可能要求人工确认。见
  `packages/desktop/src-tauri/src/agent/task_sync/ownership_inbox.rs:795`。
- 空分支不能无条件归到当前分支：历史事故中，feature 分支任务目录残留在 main 工作区，
  无条件归属会把跨分支残留污染到 main。

## Requirements

### R1 Board 创建任务始终显示分支下拉

- Board 顶部“创建任务”在项目有至少一个可用 taskSpace 时，无论只有一个还是多个，都必须显示
  “任务分支”下拉。
- 下拉选项只能来自当前选中项目的 Board taskSpace，不接受自由文本、任意分支名或项目外分支。
- 用户在表单中选中的分支必须成为创建请求的 `taskSpaceId`；最终任务归属、命令投递和
  `task.json.branch` 均以该 taskSpace 对应的分支为准。
- 切换项目后必须清空旧项目不再有效的分支选择，并重新计算默认值。

### R2 当前分支智能默认，用户可覆盖

- 桌面客户端打开创建弹窗或切换项目时，应通过已批准的本地关联读取当前检出分支。
- 当前检出分支与当前项目某个 Board taskSpace 精确匹配时，默认选择该分支。
- 当前检出分支无法读取，或同一项目存在多个本地 worktree 且无法得到唯一当前分支时，
  允许回退到当前筛选 taskSpace；没有有效筛选时，单分支项目可选择唯一分支，多分支项目要求用户选择。
- 当前检出分支已读取但不属于 Board taskSpace 时，不得静默选择其他分支；表单显示
  “当前分支尚未在 Board 关联，请手动选择已有分支”，清空自动选择并等待用户明确选择。
- 智能默认设置后用户仍可改选当前项目下任意 Board taskSpace；用户最终选择覆盖智能默认。

### R3 客户端做安全兜底，不要求 Agent 额外执行绑定

- 继续保留 `task.py start` 自动记录当前分支的现有行为。
- 当本地任务 `branch` 为空、状态为 `in_progress`、服务端对同一 task ID 没有任何既有主张时，
  桌面 Agent 在统一 ownership 门禁中重新校验当前 Git 分支等于 binding 分支，然后自动执行
  `task.py set-branch` 写入当前分支并继续同步。
- 以下情况不得自动写入当前分支：
  - 任务仍为 `planning`，尚未执行 `task.py start`；
  - 服务端已有同一 task ID 的明确分支主张；
  - 当前检出分支与 binding 不一致、detached HEAD 或 Git 分支校验失败；
  - 任务已明确记录为其他分支。
- 不满足安全兜底条件时继续沿用现有待归属人工确认或错分支暂停行为。

### R4 兼容与错误展示

- 浏览器页面或未关联本地仓库的桌面客户端不强制读取本地分支；仍展示分支下拉，并允许从
  Board 已有 taskSpace 手动选择。
- 分支探测失败不能阻止用户查看表单；不得把失败静默解释为某个分支。
- 创建提交仍在服务端重新校验 taskSpace 存在、当前用户可写、项目处于可用状态。
- 不新增服务端 API、数据库字段或 Tauri 命令；复用现有分支探测和任务归属能力。

## Acceptance Criteria

- [ ] AC1：项目只有一个 Board 分支时，Board 顶部创建弹窗仍显示可操作的“任务分支”下拉；
      选项显示该唯一分支。
- [ ] AC2：项目有多个 Board 分支时，用户可以选择任意一个；创建请求携带所选 taskSpace，
      最终任务出现在所选分支。
- [ ] AC3：桌面端当前检出分支与 Board 分支精确匹配时，创建弹窗默认选中该分支。
- [ ] AC4：桌面端当前检出分支未被 Board 关联时，弹窗清空自动选择并提示用户手动选择；
      下拉中不存在该未关联分支。
- [ ] AC5：切换项目后，不会保留上一项目或已失效的 taskSpace；提交按钮在未选择有效分支时禁用。
- [ ] AC6：本地 Agent 正常执行 `task.py start` 后，任务带有当前分支且可正常同步。
- [ ] AC7：本地任务 `branch` 为空、状态为 `in_progress`、当前分支与 binding 一致且服务端无主张时，
      客户端自动写入当前分支并同步，不产生人工待归属项。
- [ ] AC8：相同空分支任务若仍为 `planning`，不会自动归属，仍进入现有待确认流程。
- [ ] AC9：空分支 `in_progress` 任务若服务端已有其他分支主张，不覆盖既有主张，不发生跨分支上传。
- [ ] AC10：分支不一致、detached HEAD 或 Git 校验失败时，不写入 `task.json.branch`。
- [ ] AC11：未知、无权或已停用 taskSpace 请求仍被服务端拒绝；前端没有自由填写分支名的入口。

## Out of Scope

- 自动创建或切换真实 Git 分支。
- 允许创建 Board 尚未登记的任意新分支。
- 自动化 commit、push、PR 或归档。
- 为 `planning` 且未 `start` 的本地任务猜测分支。
- 修改运营平台插件现有的分支选择协议。

## Open Questions

无。
