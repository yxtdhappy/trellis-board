# 实施计划

## Ordered Work

- [x] 1. 在 `packages/server/loader.js` 统一扫描任务根目录 Markdown，新增
  `artifacts.markdownFiles`，并让 `e2eReport` 兼容 `api-e2e-report.md`。
- [x] 2. 在 `packages/server/loader-cache.js` 增加根目录 Markdown 文件签名，覆盖新增、修改、删除。
- [x] 3. 在 `packages/web/src/features/board/dialogs/task-detail-artifacts.ts` 合并固定语义卡片与未认领的根目录 Markdown，
  规范化路径去重并稳定排序。
- [x] 4. 扩展 `packages/server/test/loader.test.js`，覆盖根目录全量扫描、子目录排除、API E2E 阶段推导、
  双报告兼容与缓存失效。
- [x] 5. 新增 `packages/web/test/task-detail-artifacts.test.js`，覆盖固定卡片保留、通用卡片追加和路径去重。
- [x] 6. 在真实本机看板中打开 `mdp-backend-service` 的
  `12-01-data-service-01-category` 任务，确认 `api-e2e-report.md` 与任意测试 Markdown 可见并可打开。

## Validation

```powershell
yarn test --scope=server --file=loader.test.js
yarn test --scope=web --file=task-detail-artifacts.test.js
yarn test --scope=lint
```

最终在完成全部代码修改后，只执行一次项目规定的完整验证；实施阶段不额外反复构建。

真实环境验收需要同时覆盖本地模式和可用的 Team 任务详情读取，并记录到任务 E2E 报告。

## Risk And Rollback

- 高风险文件是 `packages/server/loader.js`：它同时服务本地扫描和 Team 物化扫描。
- 如果通用列表使详情明显膨胀，回滚点是把 `markdownFiles` 限制为报告类文件名；但不得重新引入
  `api-e2e-report.md` 不可见的问题。
- 如果路径去重依赖分隔符而出错，统一先转换为 `/` 再比较。
- 产物新增属于可选字段，不涉及数据迁移；回滚代码即可恢复旧展示。

## Pre-Start Review

- `prd.md` 的验收项必须由用户明确确认。
- `design.md` 与 `implement.md` 存在后再执行 `task.py start`。
- 实施前加载 `trellis-before-dev`，实施后按 `trellis-check` 与看板 E2E 流程收口。
