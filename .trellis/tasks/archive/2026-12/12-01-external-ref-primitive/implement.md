# 实施计划：平台级外部引用原语

配套 `prd.md` / `design.md`。顺序即依赖顺序，每个子任务单独走 Trellis 流程（start → 实现 → check → commit → archive）。

## 阶段划分

| 阶段 | 子任务 | 出口条件 |
|---|---|---|
| P0 | `12-01-extref-p0-plugin-boundary` | 插件边界收窄合入，179 项插件测试全绿 |
| P1 | `12-01-extref-task-uid` | `task.json.uid` 落盘 + `migrate-uid` 对全部存量仓库幂等 |
| P2 | `12-01-extref-server-schema` | `v15` 上线，派生单测通过，全量重建 job 可 `--dry-run` |
| P3 | `12-01-extref-server-api` | 六个路由 + 审计 + 错误码通过路由测试 |
| P4 | `12-01-extref-reservation` | TTL 过期、并发 claim、冲突裁决用例通过 |
| P5 | `12-01-extref-host-capability` | `ctx.external.*` 可用，namespace 越界 403 有测试 |
| P6 | `12-01-extref-witops-provider` | 三源可切、面板徽标与解绑/重指可用、离线补账通过 |
| P7 | `12-01-extref-rollout` | 测试矩阵补齐、灰度与回滚演练完成 |

## 每个子任务的 DoD

1. 代码 + 单测/路由测试通过（命令见下）。
2. `.trellis/spec/` 对应条目更新（`plugin-runtime` 能力表、`desktop-realtime-sync` 派生契约、
   `server-*` 若涉及）。
3. `plugins/witops-core/README.md` 或服务端 API 文档同步（涉及用户可见行为时）。
4. `task.py stamp-check` + `set-commit` + `verify --strict` 无 findings，或经 owner 确认 override。
5. 工作提交包含任务目录（沿用项目惯例）。

## 验证命令

```bash
# 服务端
node --test packages/server/test/*.test.js
node scripts/test.mjs                       # 全量（注意既有 16 项本机环境失败）

# 插件
node scripts/test.mjs --scope=plugins
node --test plugins/witops-core/test/*.test.js

# 格式
npx oxfmt --check <改动文件>

# 实机（4517 插件宿主 + 4401）
.worktree/scripts/plugin-host.sh restart
curl -sH 'authorization: Bearer dev-local-plugin-token' \
  http://127.0.0.1:4517/s/dev-local-plugin-secret/witops-core/panel/index.html -o /dev/null -w '%{http_code}\n'
```

## 风险前置动作

- P0 先在 `plugins/*/index.js` 全量 grep `ctx.env`（当前 0 处）与 `ctx.tasks.list` 无
  `repositoryId` 的 3 处调用点，确认改造面。
- P2 之前先在测试库复制一份 `team.db`，全量重建 job 先跑 `--dry-run` 出差异报表。
- P6 灰度期间保持 `TRELLIS_WITOPS_LINKS=shadow`，观察日志关键字
  `external_ref. mismatch`。

## 不做

- 不引入插件数据库句柄。
- 不改 `.trellis` 文件存储形态（只加字段）。
- 不做跨 provider 自动合并。
