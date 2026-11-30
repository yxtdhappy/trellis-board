# Implementation Report

## Scope

已按 PRD 将 `.agents/` 改为本机目录：项目初始化始终在根 `.gitignore` 的共享反忽略小节之后写入
`/.agents/`；一键初始化提交不再暂存 `.agents/`；存量已跟踪目录会在索引安全的条件下递归移出索引，
保留工作区文件，并把删除记录纳入同一次 `初始化trellis` 提交。

## Files Changed

- `packages/desktop/src-tauri/src/agent/onboarding.rs`
  - 从 `INITIAL_COMMIT_PATHS` 移除 `.agents`。
  - 在本机状态小节追加 `/.agents/`，并放在共享初始化文件反忽略小节之后。
  - 清理旧版本生成的 `!/.agents/`、`!/.agents/**` 受控规则。
  - 一键提交前检查完整索引；存在初始化路径以外的暂存改动时，在修改索引前失败关闭。
  - 索引安全时递归脱管 `.agents`，通过索引提交让删除记录进入同一次初始化提交。
- `packages/desktop/src-tauri/src/agent/git.rs`
- `packages/desktop/src-tauri/src/agent/git/args.rs`
- `packages/desktop/src-tauri/src/agent/git/query.rs`
- `packages/desktop/src-tauri/src/agent/git/write.rs`
  - `RmCached` 固定增加 `-r`，目录脱管不会删除工作区文件。
  - 暂存索引预检关闭 rename detection，确保重命名的源/目标路径都参与初始化范围判断。
  - 删除不再使用的 `commit_paths` / `CommitPaths`；初始化统一使用已预检的索引提交。
- `packages/desktop/src-tauri/src/agent/onboarding/tests.rs`
  - 更新 `.gitignore` 生成、顺序、旧规则迁移和幂等断言。
  - 覆盖新项目 `.agents/` 不进入初始化提交。
  - 覆盖存量 `.agents/` 递归脱管、工作区保留、同一提交记录删除和重复执行。
  - 覆盖无关暂存改动阻断，且 `.agents` 索引状态、HEAD 和 `.gitignore` 均不变。
- `packages/desktop/src-tauri/src/agent/git/tests.rs`
  - 断言递归脱管参数 `git rm -r --cached --quiet`。
- `packages/web/src/features/board/dialogs/ProjectOnboardingDialog.tsx`
- `packages/desktop/README.md`
- `README.md`
- `docs/team-operations.md`
- `docs/product-prd.md`
  - 文案统一为 `.agents/` 仅保留本机、不提交目录内容；存量跟踪目录仅记录索引删除。
- `.trellis/spec/backend/desktop-agent-runtime.md`
- `.trellis/spec/desktop/tauri-commands/index.md`
  - 同步初始化、忽略、脱管、索引阻断和测试契约。

## Decisions

- `.agents/` 和 `.trellis/.template-hashes.json` 共用本机状态小节；该小节始终最后写入，确保旧共享小节中的
  `.agents` 反忽略规则不会生效。
- 所有一键初始化提交都先做全索引预检；只要存在初始化路径以外的暂存改动，就直接返回明确错误，
  不执行任何索引写操作。
- 初始化统一使用索引提交，使 `.agents` 删除记录、模板基线脱管和初始化文件进入同一个
  `初始化trellis` 提交。
- 没有在当前 Board 仓库上执行一键提交；本仓库实际 `.agents/` 仍保持原索引状态，等待用户后续主动操作。

## Verification

已完成（不涉及构建/编译）：

- `git diff --check`：通过。
- `git ls-files --eol` 检查本次修改文件：全部为 `w/lf`。
- 全仓定向搜索当前文档/规范中的 `.agents` 提交语义：无残留“共享或待提交”描述；历史任务和 journal 未改。
- 定向搜索生产代码：`INITIAL_COMMIT_PATHS` 已不再包含 `.agents`，脱管参数已包含 `-r`，
  `CommitPaths` / `commit_paths` 已无残留。
- 隔离临时 Git 仓库验证：即使已跟踪 `.agents` 文件存在未暂存修改，`git rm -r --cached --quiet -- .agents`
  仍返回 0，文件保留在工作区，`ls-files` 不再包含该目录，索引中出现删除记录。
- 当前 Board 仓库的 `.agents` 仍有 62 个索引文件；本次没有执行一键提交，因此没有改变其实际索引状态。

待最终验证（按要求尚未运行）：

```powershell
cargo fmt --check
cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml
yarn test
git diff --check
```

Rust 测试会覆盖：

- `.gitignore` 含生效的 `/.agents/`，且位于共享放行规则之后。
- 新项目 `.agents/` 不进入 `初始化trellis` 提交。
- 存量 `.agents/` 递归移出索引，工作区文件及未提交本地修改保留，删除记录进入同一提交。
- 无关暂存改动阻断时索引、HEAD 和工作区规则均不变。
- 重复初始化/一键提交不重复添加规则、不产生空提交。

## Open Risks

- `packages/desktop/src-tauri/src/agent/onboarding.rs` 在本次修改前就已超过
  `desktop-agent-runtime.md` 的 1,200 行模块上限；本次没有顺带做大范围拆分，以避免把行为变更和
  机械重构混在一次交付中。该既有结构债仍需单独任务处理。
- Rust 测试和格式化尚未运行；在最终统一编译前，语法、编译和真实 Git E2E 结果仍为未验证状态。
- 工作区存在其他并行任务的未提交改动（包括 task ownership、Board/Web 组件等）；本次未读取或回退这些改动，
  也未把它们纳入实现报告的文件清单。
- 未执行真实存量项目的破坏性脱管演练；相关行为由隔离临时仓库 Rust 测试覆盖，待最终测试运行确认。
