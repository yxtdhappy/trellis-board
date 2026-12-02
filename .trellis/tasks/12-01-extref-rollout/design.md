# 设计：灰度与对账

## 灰度

- 服务端能力默认开启（表结构向后兼容，无数据则不产生行）。
- 插件侧用 `linksSource` 从 `file` 起步，观测一周后切 `shadow`，稳定后切 `server`。
- 回滚：`linksSource` 改回 `file` 即可，无需迁移数据；服务端行的撤销靠 `meta.external` 派生。

## 对账

`scripts/extref-reconcile.mjs` 只读数据库，输出总数/状态分布/遗留(legacy=1)/冲突数，支持 `--json`。

## 测试策略

端到端：两个任务派生声明同一 ref → 双 conflict → keep 裁决 → 单 active；对账脚本断言统计口径。
