# Implementation Plan: 完整适配 OpenCode 2.0

> 只有在用户显式确认 PRD / design / implement 并执行 `task.py start` 后，方可进入本清单实施。

## 工作区约束

- 保持工作区既有无关改动原状：`.gitignore`、`AGENTS.md`、`.trellis/tasks/archive/2026-12/12-27-adapt-antigravity-v2/.state-events.jsonl`。
- 编码阶段遵循最小改动原则；全部代码改动完成后再统一执行一次测试验证。

## 实施顺序

### 1. `.trellis/` 核心脚本更新与 overlay 同步

- [ ] `.trellis/scripts/common/active_task.py`：`_ENV_SESSION_KEYS` 在 `dsh` 后新增 `("opencode", ("OPENCODE_SESSION_ID",))` 并附 2026-12-28 `v2.6.7` 实测注释。
- [ ] `.trellis/scripts/common/cli_adapter.py`：更新 `opencode run` 分支（`--auto`、`--session`、小写 `debug`、`--standalone` 与 `--print-logs` 配套）及核查 `supports_session_id_on_create`。
- [ ] 运行 `python3 trellis-kit/build_overlay.py` 将核心脚本同步至 `trellis-kit/overlay/.trellis/`。

### 2. `trellis-kit/` OpenCode 2.0 模板、库与元数据

- [ ] `trellis-kit/overlay/.opencode/plugins/inject-subagent-context.js`：支持 `shell` / `bash` 与 `subagent` / `task`，读取 `args.agent || args.subagent_type`，增加 `<!-- trellis-hook-injected -->` 幂等保护。
- [ ] `trellis-kit/overlay/.opencode/lib/trellis-context.js`：`PYTHON_CMD` 非 Windows 改为 `"python3"`；`getContextKey()` 接入 `process.env.OPENCODE_SESSION_ID`；更新旧注释。
- [ ] `trellis-kit/overlay/.opencode/lib/session-utils.js`：`PYTHON_CMD` 非 Windows 改为 `"python3"`；`/trellis:finish-work` → `/trellis/finish-work`；确认零引用后移除 V1 死代码 `hasPersistedInjectedContext` 等。
- [ ] `trellis-kit/overlay/.opencode/lib/context-visibility.js`：`prependEphemeralText` 兼容 V2 `content` 数组与 V1 `parts`；确认零引用后移除未使用 V1 死导出。
- [ ] 新增 V2 `trellis-kit/overlay/.opencode/agents/trellis-{implement,check,research}.md`（原生 `permissions` 有序数组、`shell`/`edit` 动作名）。
- [ ] 新增 V2 `trellis-kit/overlay/.opencode/package.json`（`@opencode/plugin` `^2.6.0`）。
- [ ] `trellis-kit/manifest.json`：登记上述 4 个 `platform: "opencode"` 组件。
- [ ] `trellis-kit/platforms/registry.json`：更新 `opencode` 的 `capabilities`（`agents: true`, `hooks: true`）、`paths`（新增 `agents`, `plugins`）、`commandPrefix`（`"/trellis/"`）。

### 3. `plugins/acp-dispatch` 零配置 `opencode acp` 对齐

- [ ] `plugins/acp-dispatch/server/services/generic-dispatch.js`：导出 `resolveCommandArgs`。
- [ ] `plugins/acp-dispatch/server/services/dispatch.js`：复用 `resolveCommandArgs`，在 `ensureCommand()` 前记录 `explicitCommand`，在 `newClient()` 中传入归一化后的 `args`。

### 4. `packages/server/templates/workspace` V2 重建

- [ ] 解包现有 `workspace-template.zip`，仅替换 `.opencode/plugins/*.js`、`.opencode/lib/*.js`、`.opencode/agents/trellis-*.md`、`.opencode/package.json`、`.opencode/commands/trellis/start.md` 及 `template-manifest.json`（`version: "0.6.16-template-3"`）。
- [ ] 按稳定字典序重新打包为 `workspace-template.zip`，重算并更新 `packages/server/templates/workspace/manifest.json` 全部哈希/大小/计数。
- [ ] 同步更新 `packages/server/templates/workspace/README.md` 版本说明。

### 5. 自动化测试更新与新增

- [ ] `scripts/test/trellis-kit.test.js`：
  - `inject-subagent-context.js` 行为测试：V2 `shell` 注入 `TRELLIS_CONTEXT_ID`、V2 `subagent`（`agent` 字段）注入上下文与幂等防重入、V1 `bash`/`task`/`subagent_type` 兼容路径；
  - `session-start.js` / `inject-workflow-state.js` 在 V2 `session.context` 下输出校验及 `prependEphemeralText` V2 `content` 兼容；
  - `OPENCODE_SESSION_ID` 在 `active_task.py` 与 `trellis-context.js` 输出一致 key `opencode_ses_xxx`；
  - `cli_adapter.py` `opencode run` 参数断言；
  - `apply.py --platform opencode` 落盘全部新资产（含 V2 agents 与 V2 `package.json`）及 `registry.json` 元数据校验。
- [ ] `plugins/acp-dispatch/test/index.test.js`：新增用例断言零配置发现 `opencode` 时 `dispatch.js` 实际传参 `['acp']`，显式 `args` 时按配置传参。
- [ ] `packages/server/test/team-workspace-template.test.js`：更新版本断言为 `0.6.16-template-3`，新增校验归档内 `.opencode/` 为 V2 插件/agents/package.json。

## 统一验证清单（全部代码改动完成后执行一次）

```bash
node --test scripts/test/trellis-kit.test.js
node --test plugins/acp-dispatch/test/index.test.js plugins/acp-dispatch/test/generic-dispatch.test.js
node --test packages/server/test/team-workspace-template.test.js
yarn test
```

外加临时目录真机验证（使用本机 `opencode v2.6.7`）：
- `apply.py --target "$TMP" --force --platform opencode`
- `cd "$TMP" && opencode --standalone --print-logs --log-level warn debug agents` 确认 3 个插件无报错加载、3 个 `trellis-*` agent 以原生 V2 `permissions` 解析且无 V1 废弃告警。

## 阶段审查门禁

1. **实施后检查（Phase 2.2）**：派发独立 `trellis-check` 子代理核对 PRD / design / implement 与跨层一致性，产出 `{TASK_DIR}/check-report.md`（`mode: independent`）。
2. **后端 API E2E（Phase 2.2.1）**：针对 `/api/teams/:teamId/workspace-template` 与 `/manifest` 路由记录测试验证结果到 `{TASK_DIR}/api-e2e-report.md`（或说明与集成测试等价覆盖边界）。
3. **Spec 同步（Phase 3.3）**：评估是否将 OpenCode 2.0 适配约束（`shell`/`subagent` 工具名、`OPENCODE_SESSION_ID`、`acp-dispatch` 零配置 `['acp']`）同步至 `.trellis/spec/backend/plugin-runtime.md` 或 `.trellis/spec/backend/desktop-agent-runtime.md`。
4. **提交与归档（Phase 3.4-3.5）**：完成验证汇报后等待用户明确授权“可以归档”或“可以执行 finish-work”，未经授权不得自动归档。

## 回滚点

- 任意步骤发现 OpenCode `v2.6.7` 运行时行为与预期不符时，立即回退或重新评估设计；本次无数据库迁移、无线上协议破坏性变更。
