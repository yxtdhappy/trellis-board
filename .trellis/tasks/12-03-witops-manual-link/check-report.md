---
mode: inline-self-check
agent: main-session
session: local
commit: bc173b1cb1456af8070e2c1221aac91820a17f46
base: 841f167e
scope: packages/server/plugins/task-service.js,packages/server/plugins/sdk.js,packages/server/plugins/protocol.js,packages/server/plugins/supervisor.js,packages/server/plugins/version.js,packages/server/team/external-refs/service.js,packages/server/team/external-refs/derive.js,packages/server/team/snapshot/shared.js,packages/server/team/snapshot/apply.js,plugins/witops-core
---
# 检查报告

## 范围检查

- 只改手动关联所需的宿主任务/外部引用能力、witops-core 插件服务与面板。
- 未修改 WitOps 平台接口契约、Trellis task.json 结构、看板其他插件。
- 未新增依赖、未写密钥、未提交测试数据。
- `linksSource` 默认从 `file` 改为 `shadow`，保留 `file`/`server` 回退。

## 自动化检查

| 检查 | 结果 |
| --- | --- |
| `yarn test --scope=plugins --file witops-core` | 124/124 通过 |
| `yarn test --scope=server` | 629/629 通过 |
| `npx oxfmt --check <changed files>` | 通过 |
| `node --check <changed scripts>` | 通过 |
| `python3 .trellis/scripts/task.py validate 12-03-witops-manual-link` | 通过 |

## 手工验收（ego / 4401 / 4517）

| 场景 | 结果 |
| --- | --- |
| 活跃任务关联 T174732 → `12-03-witops-manual-link` | 成功；DB 行 `active`，`task.json` 写入 `meta.witops`/`meta.external`，Trellis 列单徽标 |
| 归档任务关联 T173768 → `archive/2026-11/11-19-witops-core-task-panel-enhance` | 成功；DB 行 `archived=1`，归档 `task.json` 未修改，提示只写数据库 |
| 详情解除活跃关联 | 成功；DB 行 `revoked`，`meta.witops` 删除 |
| 详情解除归档关联 | 成功；DB 行 `revoked`，文件未动 |
| 已占用任务在弹窗中 | 禁用并提示「已关联 T174732」 |
| 直接 POST 冲突 | 409 `TRELLIS_TASK_OCCUPIED` / `WITOPS_ITEM_LINKED` |

## 说明

- 验收中发现并修复了 `panel/dialogs/link.js` 未登记白名单、文件/DB `taskKey` 前缀不同导致重复徽标两个问题，均已补测试。
- 工作区 `yarn format:check` 仍会因仓库既有未格式化文件失败；本次只保证改动文件格式通过。
