# 实施报告

## Summary

已实现任务根目录 Markdown 全量读取、`api-e2e-report.md` E2E 回退，以及前端产物合并去重。
列表接口继续不返回产物正文，Team 物化任务继续复用同一个扫描器。

## Files Changed

- `packages/server/loader.js`
  - 一次性扫描任务根目录直接普通 `.md` 文件。
  - 固定产物继续使用原字段；新增 `artifacts.markdownFiles`。
  - `e2eReport` 优先 `e2e-report.md`，缺失时回退 `api-e2e-report.md`。
- `packages/server/loader-cache.js`
  - 任务缓存签名加入根目录 Markdown 文件名与文件状态，覆盖新增、修改、删除。
- `packages/web/src/features/board/dialogs/task-detail-artifacts.ts`
  - 保留固定语义卡片顺序。
  - 追加未被固定卡片认领的 `markdownFiles`，规范化路径去重并稳定排序。
- `packages/server/test/loader.test.js`
  - 增加根目录扫描、子目录排除、任意 Markdown 缓存失效、API E2E 回退和双报告测试。
- `packages/web/test/task-detail-artifacts.test.js`
  - 增加固定卡片保留、通用卡片追加、路径去重和双 E2E 报告展示测试。

## Verification

- `yarn test --scope=server --file=loader.test.js`
  - PASS：31 tests，31 passed，0 failed。
- `yarn test --scope=web --file=task-detail-artifacts.test.js`
  - PASS：2 tests，2 passed，0 failed。
- `yarn oxfmt --check packages/server/loader.js packages/server/loader-cache.js packages/server/test/loader.test.js packages/web/src/features/board/dialogs/task-detail-artifacts.ts packages/web/test/task-detail-artifacts.test.js`
  - PASS：本次改动文件格式正确。
- `yarn workspace @trellis-board/web exec oxlint src/features/board/dialogs/task-detail-artifacts.ts`
  - PASS：本次修改的前端文件无 lint 错误。
- 真实任务扫描冒烟：`mdp-backend-service/.trellis/tasks/12-01-data-service-01-category`
  - PASS：`e2eReport` 指向 `api-e2e-report.md`。
  - PASS：`markdownFiles` 包含 `api-e2e-report.md`、`check-report.md`、`design.md`、
    `implement.md`、`implementation-report.md`、`prd.md`。
  - PASS：E2E 阶段推导为完成。
- `git diff --check`
  - PASS：无空白错误。

## Repo-Level Check Notes

- `yarn test --scope=lint` 的首轮格式检查发现 26 个文件格式问题；其中本次修改的
  `packages/server/test/loader.test.js` 已格式化并通过复查，其余 25 个为未修改文件。
- Web 全量 TypeScript 检查被未修改文件
  `packages/web/src/hooks/useClientUpdate.ts` 与
  `packages/web/src/lib/client-update.d.ts` 的无效字符阻断；这两个文件不在本次 diff 中。
- 最终 `yarn build` 同样被上述两个未修改文件的 `TS1127/TS1128` 阻断，未进入 Vite 产物阶段。

## Open Risks

- 已由主会话完成隔离 Team 服务和真实浏览器点击验收，证据见 `api-e2e-report.md` 与 `e2e-report.md`。
- 本次是 Web L2 实测；未构建或启动真实 Tauri 客户端，本次变更不涉及桌面 IPC。
- 未创建最终工作提交；Trellis `verify` 当前仅因 `commit_missing` 和相应 check 绑定待提交而失败。
