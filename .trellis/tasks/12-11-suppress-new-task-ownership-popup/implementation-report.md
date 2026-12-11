# Implementation Report — 抑制新建任务的归属确认弹窗

## 改动文件

### `packages/desktop/src-tauri/src/agent/task_sync/ownership_inbox.rs`

| 行 | 改动 |
| --- | --- |
| 33-38 | `OwnershipReview` 新增 `pub(super) silent: bool`（一行注释说明为什么：服务端无任何 claim 的未归属任务，页面收件箱已提示，不弹实时确认窗） |
| 115-120 | `remember_ownership_reviews` 构造 fresh review 时透传 `silent: review.silent`（cursor `ownership_pending` 写入逻辑不变） |
| 541-544 | `ownership_event` 的 `items` 映射前加 `.filter(\|review\| !review.silent)`；`items.is_empty()` 时函数已提前 return，silent review 不发事件 |
| 931-936 | `resolve_task_ownership` 唯一 push 点置 `silent: claims.is_empty() && !ownership_task_in_progress(group)` |

未改动：`sync_api.rs` 的 `list_task_ownership`（手动归属对话框仍列出这些任务，R6）、cursor `ownership_pending` 写入、`sync_ownership_inbox`、任何自动 `set-branch`（R2 门禁不变）、`.trellis/scripts`、服务端接口、web。

### `packages/desktop/src-tauri/src/agent/task_sync/tests/ownership_inbox.rs`

- 新增 `inbox_fixture_capturing_events`（`:147`）：在原 fixture 基础上把 emit sink 换成捕获 `Arc<std::sync::Mutex<Vec<Value>>>` 并作为第 7 个返回值返回；`inbox_fixture_with_ownership`（`:130`）改为薄包装并丢弃 events，其他用例签名与行为不变。
- `planning_empty_branch_remains_pending_ownership`（`:300`）改用捕获 fixture，保留原有断言（1 个 review、`TASK_OWNERSHIP_REQUIRED`、`branch` 仍为 null），新增：
  - `cursor.ownership_pending` 仍包含该任务目录（门禁与待归属提示不变，R2）；
  - 未发射任何 `task_ownership_review` 事件（R1 / AC1 / AC5）。
- 新增 `conflicting_claims_still_emit_ownership_review`（`:355`）：服务端对同一任务返回两个不同显式 `taskBranch`（`main` / `dev`）→ `silent == false`，且恰好发射 1 个 `task_ownership_review` 事件、`items[0].taskDir` 为该目录（R3 / AC3）。

## 关键决策

- `silent` 只在 `resolve_task_ownership` 的唯一 review push 点计算，来源是本次 `fetch_task_ownership` 拉到的 `claims`；`remember_ownership_reviews` 仅透传，避免 fresh/pending 去重路径重新推断。
- `silent` 判定按设计写成 `claims.is_empty() && !ownership_task_in_progress(group)`：claims 非空（冲突、分支不收敛）一律 `silent=false`；`in_progress` + claims 空走 `binding_head()` 复核后的当前分支兜底（该路径不会落到 push 点），行为不变；单 taskSpace 唯一分支推断同样在 push 点之前返回，行为不变。
- 事件抑制发生在 `ownership_event`，不改 cursor 与服务端 ownership-inbox：上传门禁、页面「待归属任务」提示、手动归属对话框全部保留。

## 验证（实际执行）

```
cd packages/desktop/src-tauri && cargo test --bin trellis-board-client ownership_inbox
```

关键输出：

```
running 17 tests
test agent::task_sync::tests::ownership_inbox::conflicting_claims_still_emit_ownership_review ... ok
test agent::task_sync::tests::ownership_inbox::planning_empty_branch_remains_pending_ownership ... ok
test agent::task_sync::tests::ownership_inbox::existing_other_branch_claim_wins_over_current_branch_fallback ... ok
test agent::task_sync::tests::ownership_inbox::current_branch_fallback_requires_real_binding_branch ... ok
test agent::task_sync::tests::ownership_inbox::in_progress_empty_branch_uses_checked_out_binding_branch ... ok
...
test result: ok. 17 passed; 0 failed; 0 ignored; 0 measured; 470 filtered out; finished in 1.24s
```

格式检查（只针对本次改动的两个文件，未执行 `cargo fmt --all`）：

```
rustfmt --edition 2021 --check src/agent/task_sync/ownership_inbox.rs src/agent/task_sync/tests/ownership_inbox.rs
→ 无输出，exit 0
```

编译警告 2 条，均为改动前既有：`src/agent/git.rs:30` unused import `GitWorktree`；`tests/ownership_inbox.rs:5` `mock_inbox_server` never used（本次未新增/删除其调用方）。

未执行 git commit / git add。

## 未决风险

- AC6（`.trellis/spec/backend/task-ownership-and-conflict-idempotency.md` 同步描述新行为）留待 Finish 阶段。
- AC1/AC2 的实机验收（新 worktree 建 planning 任务不弹窗、`task.py start` 后提示消失）未在本次执行，仅由单测覆盖事件抑制与 pending 保持。
- 未跑全量测试套件；仅跑 `ownership_inbox` 模块的 17 个用例（470 个被过滤）。
