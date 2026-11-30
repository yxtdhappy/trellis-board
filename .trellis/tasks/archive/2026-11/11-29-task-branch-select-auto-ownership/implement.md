# 实施计划

## 1. Web branch selector

- [ ] 新增 `packages/web/src/lib/create-task-branch.js` 与 `.d.ts`，实现分支选择纯函数。
- [ ] 在 `BoardPage` 中基于 `localAssociations` 和现有
      `inspect_associated_project_branches` 实现 `resolveCurrentBranch` callback。
- [ ] 将 callback 传给 `CreateTaskDialog`；处理打开、项目切换、taskSpace 变化的旧请求竞态。
- [ ] 修改 `CreateTaskDialog`：始终渲染“任务分支”下拉，应用智能默认、用户覆盖和 warning。
- [ ] 保持创建请求只提交 taskSpaceId，不新增服务端参数。
- [ ] 同步更新 `.trellis/spec/frontend/rendering-and-state.md` 中“单分支隐藏选择器”旧契约。

## 2. Desktop safe fallback

- [ ] 在 ownership 解析中提取本地 `task.json.status`，保持 branch/id 现有解析兼容。
- [ ] 在无 claim、空 branch、`in_progress` 时调用 `binding_head()` 复核真实 Git 分支。
- [ ] 仅在复核成功后调用现有 `set_task_directory_branch()`，写后重新读取并验证。
- [ ] 保持 planning 空分支、错分支 claim、branch guard 失败和只读 binding 的现有行为。
- [ ] 同步更新 `.trellis/spec/backend/task-ownership-and-conflict-idempotency.md` 的自动归属证据规则。

## 3. Tests

- [ ] 新增 `packages/web/test/create-task-branch.test.js`，覆盖 R2 全部选择分支。
- [ ] 扩展 `packages/desktop/src-tauri/src/agent/task_sync/tests`：
      in_progress 自动归属、planning 不归属、已有 claim 不覆盖、branch guard 失败不写入。
- [ ] 如 ownership 索引/持久投影受影响，增加不读正文、重启和缓存不绕过分支守卫回归。
- [ ] 不新增 React 渲染框架；组件交互通过构建和真实浏览器验收。

## 4. Validation

按顺序执行，不在中途为小阶段反复构建：

```powershell
yarn format:check
yarn test
yarn build
cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml
```

浏览器验收：

- 单分支项目仍显示“任务分支”下拉；
- 多分支项目可改选任意 Board 分支；
- 当前分支匹配时自动选中；
- 当前分支未关联时显示 warning 且不允许无选择提交；
- 项目切换后无旧 taskSpace 泄漏。

桌面验收：

- 本地 `task.py start` 后任务 branch 正确；
- planning 空 branch 不被自动写入；
- in_progress 空 branch、无服务端主张时自动写入当前 binding 分支；
- 服务端已有其他分支主张时不覆盖；
- 切换 Git 分支导致 binding mismatch 时不写 `task.json`。

## 5. Risk and rollback points

- 风险点 1：多 worktree 当前分支歧义。处理方式：不自动选择，回退手动。
- 风险点 2：空分支残留任务被误判定。处理方式：只对 `in_progress`、无 claims 且经过真实
  branch guard 的任务自动归属。
- 风险点 3：异步分支探测迟到覆盖用户手动选择。处理方式：effect cleanup + 用户交互后停止
  自动覆盖。
- 回滚点 1：恢复单分支只读展示逻辑。
- 回滚点 2：移除 Rust 兜底；已写入的 branch 元数据保留。

## 6. Review gate

- [ ] PRD 已由用户显式确认。
- [ ] 分支下拉与本地任务自动归属的边界没有再变化。
- [ ] task_type=complex，design.md/implement.md 存在。
- [ ] implement.jsonl/check.jsonl 已引用真实 spec。
- [ ] 用户确认后才执行 `task.py start`。
