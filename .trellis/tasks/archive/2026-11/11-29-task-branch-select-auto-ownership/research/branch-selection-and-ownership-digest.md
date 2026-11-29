# 分支选择与任务归属约束摘要

## Board 创建入口

- `packages/web/src/pages/board/BoardPage.tsx:582` 打开顶部创建任务弹窗。
- `packages/web/src/features/board/dialogs/CreateTaskDialog.tsx:224` 当前只在 taskSpace 数量大于 1
  时显示选择器；单分支显示只读文案。
- 表单最终只提交 `taskSpaceId`；服务端 `packages/server/team/task-command-service.js:182`
  按该 taskSpace 校验写权限并创建命令。
- 桌面 `packages/desktop/src-tauri/src/agent/task_command.rs:455` 调用
  `task.py create --no-start`，随后在 `:490` 调用 `task.py set-branch` 写入绑定分支。

## 当前分支探测

- `packages/desktop/src-tauri/src/agent/branch_inspect.rs:10` 提供只读分支探测结果：
  `repoPath/currentBranch/branches`，detached HEAD 时 `currentBranch=null`。
- `packages/web/src/components/layout/project-rail/association.ts:30` 归一化
  `list_local_associations` 结果；本地关联包含 `projectId/taskSpaceId/repoPath/status` 等字段。
- 现有 `packages/web/src/lib/branch-rebind.js:19` 使用同一探测能力处理分支重绑，可复用其归一化思路。

## 本地 Agent 创建任务

- `.trellis/scripts/task.py:108` 的 start 路径会在 `branch` 为空时写入当前检出分支。
- `packages/desktop/src-tauri/src/agent/task_sync/snapshot.rs:17` 的 `SnapshotGroup` 当前只缓存
  `task_id/task_branch`，任务状态可从组内 `task.json` 内容短解析取得。
- `packages/desktop/src-tauri/src/agent/task_sync/ownership_inbox.rs:795` 统一解析空分支归属。
- 现有空分支自动推断来源包括：唯一服务端 claim、唯一 occurrence、单项目 taskSpace。
- 自动写入点统一调用 `packages/desktop/src-tauri/src/agent/task_command.rs:1021`
  `set_task_directory_branch()`，写后必须重新读取 task.json 验证。

## 安全不变量

- `binding.branchName == observedBranchName` 只证明仓库当前分支与 binding 一致，不证明任务目录属于该分支。
- 空 branch 不能对全部任务无条件写入当前分支；历史事故中其他分支任务目录残留在当前工作区。
- 本次只允许新增安全证据：`status=in_progress`、服务端 claims 为空、`binding_head()` 通过真实
  Git 分支守卫。
- 明确其他分支、planning 空分支、多 claim 歧义、detached HEAD 和 binding mismatch 保持现有暂停/人工确认。

## 验证要求

- Web 纯逻辑：`packages/web/test/create-task-branch.test.js`。
- 桌面归属：`packages/desktop/src-tauri/src/agent/task_sync/tests`。
- 最终统一执行：`yarn format:check`、`yarn test`、`yarn build`、
  `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml`。
- 页面交互仍需真实浏览器验收；构建成功不能替代。
