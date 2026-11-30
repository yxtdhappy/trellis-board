---
mode: independent
agent: trellis-check
session: 01a22b6a-95b2-7c51-a74f-51e840d7b5d4
base: d2b45ade8869f6958204b64fa820f72d689aec07
scope: .trellis/spec,packages,plugins
diff: sha256:9b571f2257422ff2afe9545f797803c4547c2052c90856e9fdb206b66edb0b4e
---
# WitOps Agent Skill 独立检查报告

## Findings (fixed)

- File: `packages/desktop/src-tauri/build.rs`
- Issue: 单 exe 资源嵌入只接受代码、JSON、HTML 等扩展名，导致内置 skill 的 `SKILL.md` 和 `references/*.md` 不会进入 `RUNTIME_ASSETS`，正式包无法安装技能。
- Fix: 仅对 `plugins/witops-core/agent-skill/` 下的 Markdown 文件开放嵌入，并在 Rust 资源测试中锁定 `SKILL.md`、API reference 和 CLI `.mjs`。

- File: `packages/server/plugins/agent-skill-service.js`
- Issue: 安装目标校验只检查了技能目录内部的路径，没有检查从仓库根到技能根之间已有的符号链接；`.claude/skills` 等父路径为链接时可能写到项目外。
- Fix: 在技能目录解析、marker 读取、受管文件校验和内容比较前统一检查符号链接；根路径为链接时返回 `symbolic-link` 冲突。新增不越出项目目录的回归测试。

- File: `plugins/witops-core/agent-skill/witops-workitem/SKILL.md`, `references/api.md`
- Issue: 命令示例写成相对当前工作目录的 `scripts/witops-agent.mjs`，而技能安装位置不是项目根；同时存在只有 POSIX 才支持的 `\` 续行和 `bash` 代码块标签。
- Fix: 统一使用 `<skill-dir>/scripts/witops-agent.mjs`，去掉续行，改为平台中立代码块，并补充本地 Trellis 任务创建成功、平台调用失败时保留本地任务且不自动替换的恢复规则。

- File: `plugins/witops-core/agent-skill/witops-workitem/scripts/witops-agent.mjs`
- Issue: 本机宿主的 Bearer token 过期返回 401 时会被误判为 WitOps 未登录；`fetch` 默认跟随重定向可能把本地 Bearer token 带向跳转目标。
- Fix: 识别真实宿主响应 `WITOPS_AGENT_TOKEN_INVALID / Agent API token 无效` 并返回插件不可达 exit 3；WitOps 自身 401 仍返回 exit 4；禁止 HTTP 重定向。CLI 回归覆盖真实宿主错误体、WitOps 登录错误和重定向拒绝。

- File: `plugins/witops-core/agent-skill-sync.js`, `packages/server/plugins/agent-skill-service.js`, `packages/server/plugins/supervisor.js`
- Issue: reconcile 已经发出时插件停止没有取消检查，停止边界可能继续写入技能文件。
- Fix: 同步器增加幂等 `stop()`，并注册到插件清理 effect；宿主 reconcile 服务在仓库、目标、文件和 marker 写入前检查插件是否已停止，停止后返回 `cancelled/plugin-stopped`，不再发起后续写入。

- File: `.trellis/spec/backend/plugin-testing.md`, `.trellis/spec/desktop/tauri-commands/index.md`
- Issue: 新增的 agent-skill 安装、符号链接边界和单 exe Markdown 资源释放约束未同步到规范。
- Fix: 补充符号链接拒绝、7 Agent 安装、资源嵌入和对应测试要求。

## Findings (not fixed)

- 真实 7 个 Agent 的活体加载未在本次检查中逐台验证；当前证据覆盖 7 个根映射、共享根去重、真实插件启动同步、CLI 命令和冲突行为。
- 本地 Trellis 任务创建仍由 Agent 的现有 Trellis workflow 负责；本 skill 只提供顺序和恢复约束，不增加 `task.py create` 的跨系统 hook。
- 首次安装 bootstrap 已有 Board 桌面端入口：`BoardPage.tsx:255` 仅在 `isClient` 时注入 `插件` 导航，`BoardPage.tsx:592` 渲染该视图，`DesktopPluginsView.tsx:181-312` 可直接列出内置插件并通过开关启用 `witops-core`。因此未新增 UI；没有启用插件时，Agent 自身仍无法通过 skill 提示，这是预期边界，不是本轮新增产品缺口。
- `integration-review.md` 的 401 finding 在当前代码上已过期：CLI 同时识别 `WITOPS_AGENT_TOKEN_INVALID`、`Agent API token 无效` 和旧宿主文案；测试使用真实宿主响应体并断言 exit 3，WitOps 登录 401 断言 exit 4。
- `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml plugin_host::tests::embedded_assets_cover_host_and_builtin_plugins` 未通过环境执行：Cargo 编译出的 `serde_core` build script 在 Windows 上以“never executed / 系统找不到指定的文件”失败，属于本机构建环境阻塞，不是本次代码断言失败。正式构建阶段需在可用 Rust 环境重跑资源测试。
- 未执行真实平台 API E2E；该部分由 `11-30-witops-create-api` 的持有者完成。

## Verification

- Lint: pass。`yarn oxfmt --check` 对本次 skill/CLI 文件全部通过。
- TypeCheck: 不适用；仓库没有独立 JavaScript type-check 命令，变更的 `.d.ts` 通过格式检查，运行时入口通过 `node --check`。
- Tests: pass（本次 Node 聚焦范围 18 passed；此前相关 supervisor/protocol 25 passed、真实 `task.py` facade 3 passed / 1 skipped、witops-core 主测试 51 passed、team routes/view 25 passed）。Rust 资源测试被上述 Cargo 环境阻塞，见未修复项。
- `git diff --check`: pass。

## Acceptance Assessment

- CLI 命令、错误提示、退出码、loopback discovery、本地鉴权和重定向边界已覆盖。
- 7 个产品支持的 Agent 根映射、共享根去重、版本更新、用户修改冲突、符号链接拒绝和启动/仓库变化/定时 reconcile 已覆盖。
- 产品/项目模式的真实创建由 API 任务验收；本任务没有把 fixture 通过冒充真实平台创建通过。