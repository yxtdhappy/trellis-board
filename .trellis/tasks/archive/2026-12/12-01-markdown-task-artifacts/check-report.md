---
mode: independent
agent: trellis-check
session: markdown_artifacts_check
base: b577cb46cc3eb2c8a4d8ae87ce08125cdf20e2c5
scope: packages/server/loader.js,packages/server/loader-cache.js,packages/server/test/loader.test.js,packages/web/src/features/board/dialogs/task-detail-artifacts.ts,packages/web/test/task-detail-artifacts.test.js
diff: sha256:888acdb00b38694983100ac99a2dce00fcd1be8ecfe542cb4ddefb1df0bc8537
---
# 检查报告

## Conclusion

本次变更通过代码级独立检查，未发现 P0-P2 问题，无需修改产品代码。

实现将任务根目录直接 `.md` 文件统一交给同一个扫描器处理；`api-e2e-report.md`
仅在 `e2e-report.md` 缺失时作为 E2E 兼容来源。前端保留固定产物顺序，并追加未认领的
根目录 Markdown，路径统一后去重。列表投影和 Team 物化链路没有出现额外字段泄漏或分叉实现。

## Acceptance Mapping

| 验收项 | 结论 | 证据 |
| --- | --- | --- |
| 根目录未预定义 Markdown 可展示和打开 | PASS | `loader.test.js` 断言 `notes.md`、正文和详情列表；`task-detail-artifacts.test.js` 断言通用卡片追加 |
| 固定卡片在前且不重复 | PASS | `readArtifacts()` 按 `ARTIFACTS` 生成固定项，再按规范化路径过滤 extras；Web 测试覆盖 `prd.md` 去重 |
| 子目录 Markdown 不混入 | PASS | loader 读取使用 `readdirSync(taskDir, { withFileTypes: true })`，无递归；测试断言 `research/facts.md` 不在根目录列表 |
| 仅 `api-e2e-report.md` 时参与 E2E 推导 | PASS | loader 测试断言 `e2eReport.path` 指向兼容文件、内容可读、`e2e.complete=true` |
| 双 E2E 报告均可访问 | PASS | 服务端测试断言标准报告优先且两份都在 `markdownFiles`；Web 测试断言“E2E 报告”和 `api-e2e-report` 同时出现 |
| 根目录 Markdown 变化无需重启即可生效 | PASS | `taskBaseSignature()` 加入文件名和 `statSignature()`；测试覆盖新增、修改、删除后重新解析 |
| `/api/board` 不携带 artifacts | PASS | 未修改 `toTaskListItem()` 和 scan-worker 的 artifacts 剥离逻辑；相关全量服务端测试通过 |
| 自动化测试覆盖扫描、缓存和前端合并 | PASS | 服务端 loader 31/31，服务端全量 569 passed，Web 全量 156 passed |
| 真实 `mdp-backend-service` 任务兼容 | PASS | 独立扫描 `12-01-data-service-01-category`，`e2eReport` 指向 `api-e2e-report.md`，`e2e.complete=true` |

## Findings (fixed)

无。

## Findings (not fixed)

- P3，既有仓库问题，不在本任务 diff：`yarn test --scope=lint` 的 `oxfmt --check`
  命中 25 个未修改文件，因此在执行 oxlint/typecheck 前退出。
- P3，既有仓库问题，不在本任务 diff：Web 全量 TypeScript 检查被
  `packages/web/src/hooks/useClientUpdate.ts` 和
  `packages/web/src/lib/client-update.d.ts` 的 `TS1127 Invalid character` 阻断。
- P3，验收层剩余项：本检查代理未执行真实浏览器点击和 Team 任务空间物化链路；
  需由主会话在最终 API/UI E2E 中补齐。代码路径已确认 Team 物化复用 `scanRepository()`。

## Verification

- Targeted server tests: PASS，`loader.test.js` 31/31。
- Full server tests: PASS，569 passed，13 skipped，0 failed。
- Targeted web tests: PASS，2/2。
- Full web tests: PASS，156/156。
- Targeted formatting: PASS，本次代码和规划制品均匹配格式。
- Targeted oxlint: PASS，本次修改的前端文件和新增测试无错误。
- Full oxlint: PASS（exit 0），仅仓库既有 warning，无本次文件新增 warning。
- Full TypeScript: BLOCKED，仅上述两个未修改文件的既有非法字符错误。
- `git diff --check`: PASS。
- Working-tree EOL: PASS，本次已跟踪修改文件均为 LF。

## Residual Risk

- 根目录文件扫描由 `readdirSync()` 完成；若任务目录在读取 `task.json` 后立即消失或权限变化，
  仍可能抛出目录读取异常。这与现有扫描器对单个任务目录存在的假设一致，未为本任务扩大错误处理范围。
- 只识别小写 `.md` 扩展名，与 PRD 和现有 Trellis 文件约定一致；`.MD` 不在本次范围。