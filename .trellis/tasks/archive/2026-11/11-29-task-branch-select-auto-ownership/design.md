# 技术设计

## 1. Boundaries

本次改动跨两层：

1. Web 创建任务表单：始终展示 Board 分支选择，并从桌面本地关联读取当前分支作为默认值。
2. 桌面任务同步：在不破坏跨分支安全门禁的前提下，为 `in_progress` 空分支本地任务增加当前分支兜底。

不改服务端 HTTP 契约、SQLite schema、Tauri command 集合或运营平台插件协议。

## 2. Board 创建任务分支选择

### 2.1 Current branch source

复用现有 Tauri 命令：

```text
inspect_associated_project_branches({ taskSpaceId })
  -> { repoPath, currentBranch, branches, ok }
```

候选关联来自 `ProjectRail` 已加载并通过 `onAssociationsChange` 传给 `BoardPage` 的
`LocalAssociation[]`。只使用：

- `projectId` 等于当前创建任务项目；
- `status === 'approved'`；
- `detachPending !== true`。

若当前筛选 taskSpace 有对应关联，优先探测该关联；否则探测该项目全部 approved 关联。
所有成功结果去重后：

- 只有一个 `currentBranch`：返回该分支；
- 没有可读结果：返回未探测到；
- 多个不同 `currentBranch`：视为歧义，返回未探测到。

该解析函数放在 `BoardPage` 的局部 callback 中。不要新增全局 hook、后端接口或轮询。

### 2.2 Selection algorithm

新增纯函数 `packages/web/src/lib/create-task-branch.js`，输入：

```text
chooseCreateTaskBranch({
  taskSpaces,
  currentBranch,
  preferredTaskSpaceId
})
```

输出：

```text
{
  taskSpaceId: string,
  source: "current-branch" | "preferred" | "single-branch" | "manual",
  currentBranch: string | null,
  currentBranchOnBoard: boolean
}
```

优先级：

1. `currentBranch` 精确匹配一个 taskSpace：选择该 taskSpace；
2. 已探测到 `currentBranch` 但不匹配任何 taskSpace：返回空选择，提示手动选择；
3. 未探测到当前分支时，`preferredTaskSpaceId` 仍有效则选择它；
4. 未探测到当前分支且只有一个 taskSpace：选择唯一分支；
5. 其他情况返回空选择。

精确匹配使用 Git 分支名字符串相等，不做大小写归一化。

### 2.3 Component data flow

`BoardPage` 向 `CreateTaskDialog` 增加：

```text
resolveCurrentBranch?: (
  projectId: string,
  preferredTaskSpaceId: string
) => Promise<string | null>
```

`CreateTaskDialog` 在打开、项目变化或 taskSpace 列表变化时：

1. 先重置旧选择；
2. 调用可选 resolver；
3. 用纯函数计算默认 taskSpace；
4. 探测失败回退 preferred/single；
5. 当前分支不匹配时保持空选择并显示 warning。

提交按钮要求 `taskSpaceId` 非空且 `taskCommandState` 可提交。请求体继续只发送
`taskSpaceId`，不新增 `branchName` 字段。

### 2.4 UI

分支选择始终渲染，即使 `taskSpaces.length === 1`。标签使用“任务分支”，选项文案为
`taskSpace.branchName`。无 taskSpace 时显示现有 destructive 空状态。

状态提示：

- 自动匹配：`已自动选择当前分支：<branch>`
- 当前分支不在 Board：`当前分支 <branch> 尚未在 Board 关联，请手动选择已有分支`
- 探测失败：`无法读取当前本地分支，请手动选择 Board 已有分支`

用户仍可选择其他 Board 分支，不因自动匹配而锁定。

## 3. Local Agent task ownership

### 3.1 Normal path

`task.py start` 已自动写入当前分支，是首选路径；本次不改变该脚本行为，也不新增
“Agent 必须调用 set-branch”的协议。

### 3.2 Safe fallback

在 `resolve_task_ownership()` 的空分支分支中：

1. 保留现有服务端 claim、occurrence 和单 taskSpace 推断优先级；
2. 读取本地 `task.json.status`；
3. 仅当 `status == "in_progress"` 且服务端 `claims` 为空时启用当前分支兜底；
4. 调用 `binding_head(binding)`，该函数复用 `assert_binding_branch`，同时取得真实检出分支与 HEAD；
5. 以真实检出分支调用现有 `task.py set-branch`；
6. 重新读取目标任务，确认写入值与预期一致后放入 syncable。

伪代码：

```rust
let inferred = existing_claim_or_single_space_inference()
    .or_else(|| {
        (claims.is_empty() && task_status(&group) == Some("in_progress"))
            .then_some(observed_branch_after_branch_guard)
    });
```

其中 `observed_branch_after_branch_guard` 只能通过 `binding_head()` 获取，不能直接信任
`binding.branch_name`。

### 3.3 Why not auto-bind every empty branch

空 branch 不能区分：

- 当前分支上新创建、尚未执行 start 的任务；
- 其他分支遗留在当前工作区的未跟踪目录。

无条件归到当前分支会重新引入跨分支任务污染。`in_progress + 无服务端主张 + 真实分支守卫`
是最小且可解释的安全证据集。

## 4. Error and compatibility behavior

| 场景 | 行为 |
| --- | --- |
| Web 无桌面 capability | 不探测本地分支；显示下拉并回退 preferred/single |
| 当前分支读取成功且匹配 | 自动选中，但允许覆盖 |
| 当前分支读取成功但不匹配 | 空选择 + 明确 warning |
| 分支读取失败 | 空选择或 preferred/single 回退；显示手动选择提示 |
| 多 worktree 返回多个当前分支 | 视为歧义，不自动选择 |
| taskSpace 取消/停用 | 现有 `taskCommandState` 阻止提交 |
| 本地任务 planning 且 branch 为空 | 保持现有待归属流程 |
| 本地任务 in_progress、branch 为空、claims 为空 | 自动写当前分支 |
| 服务端已有不同分支 claim | 不覆盖，走现有暂停/确认逻辑 |
| Git 分支守卫失败 | 不写入，沿用现有错误提示 |

## 5. Validation and tests

### 5.1 Web pure logic

新增 `packages/web/test/create-task-branch.test.js`：

- current branch match 优先于 preferred；
- current branch mismatch 必须返回 manual 且不选择 preferred；
- no current branch + preferred -> preferred；
- no current branch + single -> single；
- multiple branches + no current branch -> manual；
- taskSpace 输入中的空 id/空 branch 被忽略。

### 5.2 Desktop Rust

在 `packages/desktop/src-tauri/src/agent/task_sync/tests` 增加：

- multi-taskSpace、无 claims、in_progress、空 branch -> 写入当前分支并 syncable；
- 同条件 planning -> 不自动写入；
- in_progress + 既有其他分支 claim -> 不覆盖；
- Git 当前分支与 binding 不一致 -> 不调用 set-branch；
- 写后读回值不一致 -> 命令失败。

### 5.3 Build and browser acceptance

- `yarn format:check`
- `yarn test`
- `yarn build`
- `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml`
- 浏览器：单分支仍显示下拉；多分支可切换；当前分支匹配自动选中；当前分支不匹配清空并提示。
- 真实桌面：`task.py start` 创建/启动的任务可同步；planning 空分支不自动；in_progress 空分支按新兜底处理。

## 6. Rollout and rollback

- 无数据库迁移，可直接随桌面客户端和 Web 构建发布。
- Web 回滚只需恢复创建弹窗分支展示逻辑。
- Rust 回滚移除 `in_progress` 空分支兜底；已写入的 `task.json.branch` 是普通 Trellis 元数据，
  无需迁移或删除。
- 若发现误归属，继续使用现有 `task.py set-branch` 人工修正，不通过删除服务端冲突记录解决。
