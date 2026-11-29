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
