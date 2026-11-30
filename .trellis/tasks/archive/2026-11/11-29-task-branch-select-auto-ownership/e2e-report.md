# E2E Report

## Environment

| 项 | 值 |
| --- | --- |
| 验证层级 | L2：本地最新前端静态资源 + 本地 Team 服务 + 真实 Chrome/ego |
| 工作树 HEAD | `a612bc239f69acd9cf75aec5733d32dd7593b0e9`（产品改动尚未提交） |
| 前端构建 | `yarn build` 成功；`packages/server/public/index.html` SHA-256 `CAE150D27531CC056FA38337C184D03F9C0794D5C4D6AE92DD2192D9CD167F57` |
| 服务端 | `http://127.0.0.1:4461/weint-spec-board`，PID `27396`，version `0.5.20` |
| 数据目录 | `C:\projects\_trellis-board-e2e\branch-select-11-29\server-data`，独立临时库 |
| 项目夹具 | “单分支验收项目” main；“多分支验收项目” main + release/3.0.0/dev |

## Results

| AC | 结果 | 证据 |
| --- | --- | --- |
| 单分支仍显示分支下拉 | 通过 | 创建弹窗显示“任务分支”下拉，值为 main；`evidence/02-create-dialog.png` |
| 多分支显示 Board 分支选项 | 通过 | 项目切到“多分支验收项目”后显示 main、release/3.0.0/dev；`evidence/03-multi-branch-dialog.png` |
| 用户可改选 Board 分支 | 页面级通过 | 选择 release/3.0.0/dev 后，`#create-task-space` 文本变为 `release/3.0.0/dev` |
| 项目切换不保留旧分支 | 通过 | 从单分支项目切到多分支项目后，分支选择清空为“请选择任务分支” |
| 当前分支不匹配时手动选择 | 页面级通过 | 普通浏览器无本地关联能力，弹窗显示“无法读取当前本地分支，请手动选择 Board 已有分支”，未静默落到其他分支 |
| Console / Network | 通过 | 打开创建弹窗并切换分支菜单，期间新增 Console error 为空，HTTP 4xx/5xx 为空 |
| 创建任务提交后落盘 | 未执行 | Base UI 菜单在自动化环境中的二次选择会残留旧 portal，未继续提交，避免把自动化误操作记成成功 |
| 当前分支自动匹配 | 未执行 | 该路径需要真实 Tauri capability；本机无 Cargo/rustc，无法构建当前客户端 |
| Rust 自动归属 | 未执行 | 本机无 Cargo/rustc |

## Environment Issues

- `Page.captureScreenshot` 在最后一次补充截图时 60 秒超时；前三个关键截图已成功保存。
- 当前机器 PATH 与常见 Rust 用户目录均不存在 `cargo`/`rustc`，所以 L1 Rust 测试和 L3 真实客户端验收无法执行。
- `yarn format:check` 全仓库失败，原因来自另一任务产生的 27 个无关文件；本次涉及文件单独执行
  `oxfmt --check` 全部通过。

## Cleanup

- 验收结束后停止 4461 服务进程并删除本次独立 E2E 数据目录。
- 未修改生产数据，未保留探针任务。

## Latest Client + Server Verification (2026-11-29)

### Environment

| 项 | 值 |
| --- | --- |
| 验证时间 | 2026-11-29 21:24-21:36（Asia/Shanghai） |
| 客户端 | `TrellisBoard_0.5.22_x64-portable`，页面显示 `v0.5.22` |
| 客户端进程 | 验收时 PID `4840`，WebView2 CDP `127.0.0.1:9341` |
| 服务端 | `http://spec-board.weintdata.cn/weint-spec-board/` |
| 服务端健康检查 | `status=ok`、`mode=team`、PID `107`、启动于 `2026-11-29T12:29:47.132Z` |
| 服务端版本字段 | 健康检查返回 `0.5.20`；服务端在本次功能提交 `ffb8bb1d` 之后启动，实际页面与 bundle 已包含新功能 |
| 远程 bundle | `main-0SzFFFCh.js`，包含“任务分支”“已自动选择当前分支”等本次代码 |
| 本机 Git 分支 | `mdp-backend-service=dev`、`trellis-board=main`、`mdp-report-service=release/3.0.0/dev` |
| 验证层级 | L3 真实 `0.5.22` 客户端 + WebView2 CDP + 真实 Team 服务 |

### Results

| AC / 场景 | 结果 | 证据 |
| --- | --- | --- |
| 单 Board 分支仍显示“任务分支”下拉 | 通过 | `mdp-backend-service` 只有一个 `dev` taskSpace，弹窗仍显示可操作下拉；`evidence/current-03-client-create-dialog.png` |
| 当前 Git 分支自动匹配 | 通过 | 本机 `mdp-backend-service` 当前分支为 `dev`；弹窗自动选择 `dev` 并显示“已自动选择当前分支：dev” |
| 弹窗切换项目后重新探测分支 | 通过 | 从 `mdp-backend-service` 切到 `trellis-board`，项目变为 `trellis-board`、分支变为 `main`，提示“已自动选择当前分支：main” |
| 下拉只提供 Board 已登记分支 | 通过 | `mdp-backend-service` 的下拉只有 `dev`；无自由文本输入 |
| 未关联本地仓库时要求手动选择 | 通过 | 切到 `mdp-management-web` 后显示“无法读取当前本地分支，请手动选择 Board 已有分支”，分支仍只来自 Board；`evidence/current-04-client-unassociated-manual.png` |
| 无权分支禁止提交 | 通过 | `mdp-management-web` 显示“当前账号对该分支只有只读权限”，“创建并派发”为禁用状态 |
| Console / Network | 通过 | 打开弹窗、切换项目期间 Console 无新增 error/warning；分支探测走 Tauri IPC，未产生异常 HTTP 请求 |
| 多 Board 分支同项目选择 | 未做实机 | 当前生产环境 5 个项目的每个项目都只有 1 个 taskSpace；目标 Node 测试覆盖多分支手选、当前分支优先和无默认值 |
| 当前分支已读取但未登记 | 未做实机 | 现有已关联仓库的当前分支均已登记；目标 Node 测试覆盖“清空选择且不回退其他分支” |
| 本地 Agent 空 branch 安全兜底 | 自动测试通过 | 发布 CI 的 Rust 单测通过；覆盖 `in_progress` 自动写当前分支、`planning` 不写、已有其他分支 claim 不覆盖、真实绑定分支不一致不写 |
| 生产环境实际创建任务 | 未执行 | 会写入真实 Board 和生产仓库，只为验收制造生产探针任务不划算；请求映射由前端测试和构建链路覆盖 |

### Target Tests

- `packages/web/test/create-task-branch.test.js`：当前分支精确匹配、未登记分支不回退、无分支回退、多分支要求手动选择、无效 taskSpace 过滤。
- `packages/desktop/src-tauri/src/agent/task_sync/tests/ownership_inbox.rs`：
  - `in_progress_empty_branch_uses_checked_out_binding_branch`
  - `planning_empty_branch_remains_pending_ownership`
  - `existing_other_branch_claim_wins_over_current_branch_fallback`
  - `current_branch_fallback_requires_real_binding_branch`
- GitHub Actions `46263115982`：Node tests、Rust unit tests、桌面打包和发布全部成功。

### Notes

- 健康检查版本仍显示 `0.5.20`，但服务端启动时间晚于功能提交，且真实 `v0.5.22` 客户端实际渲染了新分支下拉与自动选择逻辑。因此这是版本字段未随部署更新，不是测到了旧功能。
- 没有读取或记录 Cookie、Token、密码等凭据。
- 未修改真实 Git 分支，未创建生产任务，未删除任何现有数据。
- 验收结束后已关闭 CDP 端口，并以正常可见模式重新启动同一个 `0.5.22` 客户端（恢复后 PID `29596`）。
