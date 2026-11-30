---
mode: independent
agent: trellis-check
session: 01a22b7f-4fa6-7bf2-a074-d81b6b517511
base: d2b45ade8869f6958204b64fa820f72d689aec07
scope: .trellis/spec,packages,plugins
diff: sha256:94d3a7d1bcca8847ef7a9807ac884cf52efa380768a62c7a3c0d335c7790a9d9
---
# WitOps 创建 API 独立检查报告

## Findings (fixed)

- File: `plugins/witops-core/create-workitems.js`
- Issue: HTTP `202` 的 `linkPending`/`verifyPending` 响应仍暴露顶层 `ok:true`，只看顶层字段的 Agent 会把可恢复 pending 当作完成。
- Fix: pending 响应统一返回 `ok:false`、`pending:true`；`operation.ok` 仍只在 `completed` 为 true。CLI 同步把 API pending 保持为退出码 5。

- File: `plugins/witops-core/create-workitems.js`
- Issue: `SAVE_UNKNOWN`、`FLOW_START_FAILED`、`VERIFY_PENDING` 的错误响应和日志仍使用路由阶段 `create`，丢失真实恢复阶段。
- Fix: 错误响应头、响应体和插件日志优先使用 `error.detail.stage`，并补了三个阶段的断言。

- File: `plugins/witops-core/create-workitems.js`
- Issue: 流程启动或 `nodeTask/detail` 核验遇到登录过期时，可能被误报为业务失败或 `verifyPending`，没有提示重新登录。
- Fix: 两处都识别 `40300`/宿主 `1001` 登录失效，保留可恢复阶段并返回 `WITOPS_NOT_LOGGED_IN`；覆盖 token 模式下的流程和核验恢复。

- File: `plugins/witops-core/create-workitems.js`
- Issue: 详情核验覆盖了模块、人员、优先级、类别、环境和日期，但没有核验用户在创建时指定的标题。
- Fix: 增加 `name/title` 核验；标题被篡改时停在 `verifyPending`，并新增失败断言。

- File: `plugins/witops-core/create-workitems.js`
- Issue: 需求详情缺少平台返回编号时仍使用请求编号继续，无法证明关联对象一致。
- Fix: 缺少平台编号时返回 `REQUIREMENT_CODE_MISSING`，不再回退到用户输入。

- File: `plugins/witops-core/create-workitems.js`
- Issue: `linkPending` 重试可接受另一个 `taskKey`，可能把同一个平台记录写回不同的 Trellis 任务。
- Fix: 创建时的 `taskKey` 成为绑定身份；不同 key 的重试返回 `TRELLIS_TASK_MISMATCH`，同一 key 的延迟写回仍可恢复。

- File: `packages/desktop/plugin-host/host.mjs`
- Issue: Agent 审计阶段没有统一使用 `detail.stage`，且成功读取的 `status/requirement/preview` 不能被正确识别为完成。
- Fix: 使用现有 `extractAuditResponse`，阶段顺序为 `operation.stage → detail.stage → x-witops-stage/fallback`；读取类请求成功记录为 success，不再误记 pending。

- File: `plugins/witops-core/agent-skill/witops-workitem/scripts/witops-agent.mjs`
- Issue: API 的 `202` 或可恢复 operation 被顶层 `ok:false` 改变后，CLI 不能稳定保留 pending 语义。
- Fix: CLI 将 202、`pending:true` 和明确恢复阶段作为可重试结果，仍输出 operation 数据并返回退出码 5；真实本地 token 失效继续返回 exit 3。

- File: `.trellis/spec/backend/plugin-runtime.md`, `plugins/witops-core/README.md`, `plugins/witops-core/agent-skill/witops-workitem/references/api.md`
- Issue: 新增的 pending 恢复阶段和 taskKey 绑定语义没有同步文档。
- Fix: 已补充 `ok=false/pending=true`、恢复阶段、`operation.ok` 和 taskKey 重试约束。

## Findings (not fixed)

1. 没有在最终检查后再次创建新的 WitOps 写记录。最终检查完成前已完成真实产品/项目任务和产品/项目 Bug 写入，记录为 `T173965`、`T173966`、`B72944`、`B72945`，证据见 `api-e2e-report.md`；本轮只复跑真实登录、需求读取和预检，未重复制造平台记录。
2. 未执行完整 `yarn test`、Cargo test、Tauri build 或正式打包；这些留给主会话在所有子任务完成后统一执行。`yarn oxfmt --check` 全仓仍被 25 个与本次改动无关的既有格式差异阻断，本次变更文件单独检查通过。
3. 需求详情同时带 `flag` 和产品/项目冲突标识时的兼容策略仍需在后续真实平台样本中确认；本轮没有放宽现有严格判定。
4. `task.py verify` 仍报告 `commit_missing` 和 `check_report_unbound`，原因是用户只授权 bookkeeping commit，未授权最终代码提交；这不是本次检查代码失败。

## Verification

- Lint: `node --check` 通过。
- Format: 本次变更文件 `yarn oxfmt --check` 通过；全仓检查有既有无关文件差异。
- TypeCheck: JavaScript 项目没有独立 type-check 目标。
- Tests:
  - `plugins/witops-core/test/index.test.js`：55 passed。
  - pending/auth/title/taskKey 聚焦回归：5 passed。
  - `plugins/witops-core/test/agent-cli.test.js`：1 passed。
  - 桌面 Agent 审计、真实宿主和插件宿主：11 passed。
  - `plugin-real-task`、协议和 supervisor：29 passed，1 skipped。
  - 真实隔离宿主只读 E2E：`/status`、`/requirement?code=R37097`、项目模式 Bug `/preview` 均为 HTTP 200；未新增平台记录。
- `git diff --check`: pass。
- 完整构建、Cargo/Tauri 和真实 Team 环境审计上传：未执行。