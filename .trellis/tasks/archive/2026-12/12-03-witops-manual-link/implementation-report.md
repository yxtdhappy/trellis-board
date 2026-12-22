# 实施报告

## 实现结果

- 宿主新增 `ctx.tasks.search`：查 `sync_task_index`，可返回归档任务，`taskUid` 从归档/活跃文件内容解析（`uid || id`）。
- `external.claim` 支持 `archived`，写入 `task_external_ref.archived`；旧 slug 行按同一 `task_key` 惰性改写 `task_uid`。
- `updateMeta` 支持 `meta.witops: null` 删除；`task.json` DTO 暴露 `taskId/uid`。
- `dispatch.js:756` 的 `taskUid` 改为 `created.uid || created.taskId || taskKey`，与 derive 的 `uid || id` 对齐。
- 新增 `plugins/witops-core/server/services/manual-link.js`：`listTasks/link/unlink`，DB 为权威，活跃任务 best-effort 镜像，归档任务只写 DB。
- 新增 `GET /trellis-tasks`、`POST /link`、`DELETE /link`，`/item-detail` 返回 `trellisTasks`。
- 面板新增关联弹窗、Trellis 列「关联」入口、详情解除；`linksSource` 默认改为 `shadow`。
- 文件行与 DB 行按 `taskUid` 合并，修复同一任务因 `taskKey` 前缀不同显示两个徽标的问题。
- 面板资源白名单补登记 `dialogs/link.js`，修复 `window.WitopsLinkDialog` 未定义导致点击「关联」无反应。

## 关键代码

- `packages/server/plugins/task-service.js`：`taskUidFromContent`、`findRepository` 同时接受仓库 id/名称、`search`、`updateMeta` 的 `null` 分支。
- `packages/server/team/external-refs/service.js`、`derive.js`：`archived` 写入、按 `task_key` 惰性改写、按 `task_uid OR task_key` 撤销。
- `packages/server/team/snapshot/shared.js`、`apply.js`：`taskUidFromJson`、derive 使用 uid。
- `plugins/witops-core/server/services/manual-link.js`、`links.js`、`routes/index.js`。
- `plugins/witops-core/panel/dialogs/link.js`、`panel/views/detail.js`、`panel/views/board.js`。

## 验证结果

- `yarn test --scope=plugins --file witops-core`：124/124 通过。
- `yarn test --scope=server`：629/629 通过。
- `npx oxfmt --check`（本次改动文件）：通过。
- `node --check`（新增/修改的 panel/server 脚本）：通过。
- ego 浏览器 + 4401/4517 手工验收：活跃关联、归档关联、解除、占用禁用、409 冲突、单徽标均通过。

## 已知限制

- 「关联后 Agent 上传快照不出现 conflict」留待下一次真实上传观察，未在本次自动化中覆盖。
- 解除关联后 `task.json` 保留 `meta.external: []`（显式撤销），不是空对象。
- 测试期间 4517 曾临时指向主工作树；验收后已通过 `scripts/plugin-host.sh restart` 恢复 dev 工作树。
