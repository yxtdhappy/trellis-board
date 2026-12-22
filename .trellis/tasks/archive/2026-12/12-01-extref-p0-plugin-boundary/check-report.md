---
mode: inline-self-check
agent: main-session
session: 3f9c1b26-8f2d-4a71-9d1e-2b6f0c5a7d34
base: 6cbfff4e628e39960d1fdce3585983e841c31f3e
scope: packages/server/plugins/protocol.js,packages/server/plugins/store.js,packages/server/plugins/task-service.js,packages/server/plugins/supervisor.js,packages/server/test/plugin-boundary.test.js,packages/test-support/fixtures/plugins/echo/index.js,packages/test-support/fixtures/plugins/echo/plugin.json,plugins/witops-core/links.js,plugins/witops-core/plugin.json,plugins/scenario-copilot/index.js,plugins/scenario-copilot/plugin.json,plugins/acp-dispatch/index.js,plugins/acp-dispatch/plugin.json,.trellis/spec/backend/plugin-runtime.md
diff: sha256:879716d1751b7dc075c6ae56642ae6b6c903e733d5ff2aa0806c1296505617e6
---
# 检查报告：P0 插件边界收窄

## 变更摘要

| 文件 | 变更 |
|---|---|
| `packages/server/plugins/protocol.js` | 新增 `STORE_QUOTA_EXCEEDED = 1011` |
| `packages/server/plugins/store.js` | `createPluginStore` 支持 `quotaBytes/quotaKeys`（默认 5MB / 1000），`setState` 先算增量再按 key 数与字节数校验，超限抛 1011 |
| `packages/server/plugins/task-service.js` | `list` 要求 `repositoryId` 或显式 `scope:'all'`；`updateMeta` 只允许 `witops/external/agent`，`external` 校验 `{namespace, ref}` |
| `packages/server/plugins/supervisor.js` | `task/list` 的 `scope:'all'` 需要 `tasks:read:all`，通过后写 `task_list_all` 审计 |
| `plugins/{witops-core,scenario-copilot,acp-dispatch}/plugin.json` | 增 `tasks:read:all` |
| `plugins/{witops-core/links.js,scenario-copilot/index.js,acp-dispatch/index.js,witops-workbench/index.js}` | 跨仓库查询显式 `scope:'all'` |
| `packages/test-support/fixtures/plugins/echo/*` | fixture 同步新契约 |
| `packages/server/test/plugin-boundary.test.js` | 新增 7 项用例 |
| `.trellis/spec/backend/plugin-runtime.md` | 能力清单与 §5 任务写入契约更新 |

## 验证

```
node --test packages/server/test/plugin-boundary.test.js
# tests 7 / pass 7 / fail 0

node --test packages/server/test/*.test.js
# tests 588 / pass 588 / fail 0 / duration 16.4s

node scripts/test.mjs --scope=plugins
# tests 179 / pass 178 / fail 0 / skipped 1 / duration 29.9s

npx oxfmt --check <9 个改动文件>
# clean
```

## 过程中的两次真实回归（已修复）

1. `packages/test-support/fixtures/plugins/echo` 调 `ctx.tasks.list({})` → `plugin-repository-events` 失败
   （`Cannot read properties of undefined (reading 'some')`）。
2. `plugins/acp-dispatch/index.js` 用 `config.repositoryId ?? undefined`，未配置仓库时抛参数错误 →
   19 个 acp-dispatch 用例在 `waitForRun` 上各耗 8s 超时（这也是 `--scope=plugins` 从 30s 涨到 >900s 的原因）。
   修复后单文件 10.3s / 23 pass。

另清理了一个被中断测试遗留的 acp-dispatch 插件子进程（pid 199939，已运行 49 分钟）。

## 结论

- 边界收窄按 PRD R10 落地；`ctx.env` 白名单一项经核查**无需新增机制**（子进程环境已是
  `minimalEnvironment()` 白名单），改为回归用例锁住。
- 未覆盖：`ctx.secrets` 的 env 回退仍保留（回退面=子进程最小环境，无越权），留待后续任务评估。