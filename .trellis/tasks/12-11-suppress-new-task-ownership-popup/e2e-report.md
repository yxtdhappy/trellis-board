# 实机验收报告：抑制新建任务的归属确认弹窗

任务：`.trellis/tasks/12-11-suppress-new-task-ownership-popup/`
日期：2026-12-11
结论：**AC1 / AC2 / AC3 通过**（真实服务端 + 真实客户端二进制，headless Agent）；GUI 层（L3）未执行，原因见「未覆盖项」。

## 拓扑

| 项 | 值 |
| --- | --- |
| 服务端 | `node packages/server/index.js`，`TRELLIS_BOARD_MODE=team` `PORT=4399` `TRELLIS_BOARD_DATA_DIR=C:\projects\_trellis-board-e2e\12-11-ownership-popup\server-data` `TRELLIS_BOARD_ALLOW_LOCAL_GIT_REMOTES=true`；base path `/weint-spec-board`；`/api/health` → `{"status":"ok","mode":"team","processId":39368,"serverStartedAt":"2026-12-11T03:09:11.149Z","version":"0.5.29"}` |
| 客户端 | `packages/desktop/src-tauri/target/debug/trellis-agent.exe`（headless，与桌面端共用 `agent/` 模块树；`cargo build --manifest-path packages/desktop/src-tauri/Cargo.toml` 构建，含本次改动）；agentId `a664b84f-bd5c-4de8-b54e-91a14dab3731`，device `e2e-a1`；agent root `C:\projects\_trellis-board-e2e\12-11-ownership-popup\agents\a1` |
| 源码版本 | 工作树 HEAD `a841be0` + 未提交改动（`ownership_inbox.rs`、`tests/ownership_inbox.rs`、spec） |
| 团队 / 项目 | team `62ee2afe-3492-4fd4-a5e4-d921be636387`（E2E）；project `3113a4d1-a2cc-48aa-a912-a0611d28f8b7`（repo） |
| taskSpace | main 基线 `6cc34ec8-e71b-42cf-93bd-6a68b4f46870`（`repo` @ `main`）；worktree `64f4203c-cddc-47f0-8d29-07fe6faa8769`（`wt-feature` @ `feature/e2e-popup`，自动 attach） |
| 身份 | 管理员 `admin`（已改密）；agent 侧 developer `e2e-dev`，`repo/.trellis/.developer` 与 `wt-feature/.trellis/.developer` 均写 `name=e2e-dev` |
| 隔离根目录 | `C:\projects\_trellis-board-e2e\12-11-ownership-popup\`（`repo` / `origin.git` / `wt-feature` / `agents/a1` / `server-data` / `clients/c1`） |

## AC1：新 worktree 新建 planning 任务不弹窗，页面提示保留，任务不上传

操作（worktree 内）：

```
TRELLIS_DEVELOPER=e2e-dev python .trellis/scripts/task.py create "工作流新增定时器独立上下文与可视化调度配置" \
  --description "e2e: 验证新 worktree 中新建 planning 任务不再弹归属确认窗" \
  --slug own-demo --work-type backend --no-start
```

`task.json`：`id=own-demo`、`status=planning`、`branch=null`、`base_branch=feature/e2e-popup`。项目此时有 2 个 taskSpace（基线 + worktree），服务端对该 taskId 无 claim。

证据：

- 客户端状态：`agents/a1/live-cursors.json` → `taskSpaces["64f4203c-…"].ownershipPending = {".trellis/tasks/12-11-own-demo": {"fingerprint":"40c83fa2…","reason":"TASK_OWNERSHIP_REQUIRED"}}`；同空间 `baselines` 不含该目录（**未上传**，门禁仍拦截）。
- 服务端接口：`GET /api/ownership-inbox?teamId=62ee2afe-…` → `total: 1`，条目 `taskId=own-demo`、`reason=TASK_OWNERSHIP_REQUIRED`、`sourceBranches=["feature/e2e-popup"]`；`GET /api/team/status` → 项目 `ownershipInboxCount: 1`（页面「待归属任务 1」的数据源）。
- 无弹窗：`o2ctl services logs e2e-agent --lines 500 | grep -c task_ownership_review` → `0`；`agents/a1/logs/desktop.log` 中 `task_ownership_review` 计数 `0`（agent 未发射任何控制事件，实时弹窗与系统通知均为其下游）。

## AC2：`task.py start` 补写 branch 后提示消失并恢复同步

```
TRELLIS_DEVELOPER=e2e-dev python .trellis/scripts/task.py start 12-11-own-demo --allow-empty-context
# ✓ Status: planning → in_progress；✓ Branch recorded: feature/e2e-popup
```

45s 后证据：

- 客户端状态：cursor `ownershipPending: {}`；`baselines` 含 `12-11-own-demo/{task.json,prd.md,.state-events.jsonl}`；`revision: 1`（已上传）。
- 服务端接口：ownership-inbox `{"items":[],"total":0}`；`/api/team/status` → `ownershipInboxCount: 0`。
- 仍无 `task_ownership_review`（0 次）。

## AC3：服务端存在冲突 claims 时仍弹窗（发射通道正对照）

构造：worktree 与 main 仓库各建同名任务 `own-conflict` 并各自 `task.py start`（`taskBranch` 分别为 `feature/e2e-popup` 与 `main`，两个 taskSpace 均已上传）；随后在 worktree 把 `task.json` 的 `branch` 置空、`status` 回到 `planning`（`sed -E -i 's/"branch": "feature\/e2e-popup"/"branch": null/; s/"status": "in_progress"/"status": "planning"/'`）。

45s 内 agent stdout 打出控制事件（原文）：

```json
{"branchName":"feature/e2e-popup","items":[{"branchName":null,"choices":[{"branchName":"feature/e2e-popup","isBaseline":false,"taskSpaceId":"64f4203c-cddc-47f0-8d29-07fe6faa8769"},{"branchName":"main","isBaseline":true,"taskSpaceId":"6cc34ec8-e71b-42cf-93bd-6a68b4f46870"}],"suggestedBranchName":null,"taskDir":".trellis/tasks/12-11-own-conflict","taskId":"own-conflict","title":"归属冲突正对照"}],"taskSpaceId":"64f4203c-cddc-47f0-8d29-07fe6faa8769","type":"task_ownership_review"}
```

- 客户端状态：cursor `ownershipPending` 记录 `.trellis/tasks/12-11-own-conflict` → `fingerprint abed6a54…` / `TASK_OWNERSHIP_REQUIRED`。
- 服务端接口：ownership-inbox `total: 1`，条目 `taskId=own-conflict`、`reason=TASK_OWNERSHIP_REQUIRED`。

结论：发射通道正常，抑制是选择性的——仅「服务端无任何 claim 且任务非 in_progress」时不发射。

## 未覆盖项

- **GUI（L3，真实窗口）未执行**：`cargo build`（debug，未启用 `custom-protocol`）的客户端加载 tauri `devUrl`（`http://localhost:5199/`），本机无该 dev server，CDP 页面为 `chrome-error://chromewebdata/`（`ERR_CONNECTION_REFUSED`）。未做窗口截图；本次改动位于 agent 侧发射点，实时弹窗（`LiveSyncControlDialog.tsx`）与系统通知均为控制事件的下游，事件级证据已覆盖「不发射 / 仍发射」两侧。如需窗口级证据，需以 `--features custom-protocol` 重建客户端并由该客户端持有 binding 重新走一遍。
- AC4（`in_progress` 兜底）、AC5（归属用例）由 L1 覆盖：`cargo test --bin trellis-board-client ownership_inbox` → 17 passed / 0 failed；`cargo test --bin trellis-board-client ownership` → 47 passed / 0 failed。
- AC6：spec `.trellis/spec/backend/task-ownership-and-conflict-idempotency.md` §3/§4/§6 已同步。

## 验收中发现的环境事实（非本次改动引入）

- worktree 自动接入需要先存在候选任务目录（`worktree/mod.rs:364-382` + `discovery.rs:169-194`，空 branch 任务算候选），否则 registry 一直停在 `discovered / taskSpaceId: null`。
- 任务归属过滤按 `.trellis/.developer` 的 `name=` 行判定本地 owner（`discovery.rs:207-243`），与 `task.py create` 的 `TRELLIS_DEVELOPER` 不一致时会被当作他人任务跳过（`ownership_filter.rs:54`）。
- 同步仅在任务目录内容变化时重跑；改 `.trellis/.developer` 后需触发一次任务目录变更才会重新评估归属。
- 遗留（改动前后一致）：`remember_ownership_reviews` 按本地 `task_fingerprint` 去重，silent review 记录 fingerprint 后若服务端后来出现冲突 claims 而本地 `task.json` 字节未变，不会补弹窗。

## 清理

- 停止 service `e2e-client`、`e2e-agent`、`e2e-server`，端口 4399 / 9301 释放。
- 删除 `C:\projects\_trellis-board-e2e\12-11-ownership-popup\`（服务端数据、测试仓库、worktree、agent 状态与日志、cookie jar）。
