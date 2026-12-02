# WitOps 任务/Bug 创建能力跨 Agent 接入

## Goal

提供平台无关 skill 和 Node CLI，让 Board 支持的所有编码 Agent 根据需求号调用客户端 `witops-core` API，预检并创建关联需求的 WitOps 任务或 Bug。产品和项目模式都支持。

## Background

- 最终方案使用 API，不依赖浏览器、Playwright 或 MCP。
- 插件负责 WitOps 登录、需求读取、字段派生和写操作。
- Agent/CLI 只调用插件统一接口，不直接访问 WitOps。

## Requirements

### R1 Skill

- 触发“根据 R... 创建 WitOps 任务/Bug”。
- 不提供创建需求。
- 强制顺序：status → requirement → 补齐缺失字段 → preview → 用户确认 → create → result → link。
- 插件未启用提示去 Board 插件页启用；插件未登录提示打开现有 WitOps 面板登录。
- Agent/CLI 不接收 WiOps 密码或 token。

### R2 CLI

- 支持 status、requirement、catalog、preview、create、result、link-retry。
- JSON/Markdown 输出。
- 退出码区分参数错误、插件不可达、未登录、可重试状态和终态平台失败。
- requestId 写入输出，便于审计。

### R3 跨 Agent 分发

- 自动安装到 Claude Code、Codex、OpenCode、Pi、OMP、Antigravity、DSH 技能目录。
- 使用受管 marker、版本哈希和冲突保护。
- 同一技能内容不包含平台专属命令。

### R4 字段与确认

- 需求号必填。
- 展示需求摘要、字段来源、缺失字段和产品/项目模式。
- 产品/项目模式 Bug 使用同一命令；插件按需求模式选择对应 payload。
- 正式创建前必须得到用户明确确认。

## Acceptance Criteria

- [ ] CLI 能读取发现文件并执行全部命令。
- [ ] 任务可基于产品/项目需求创建。
- [ ] 产品/项目模式 Bug 都可创建。
- [ ] 插件未启用、未登录、参数错误和平台失败提示不同。
- [ ] 相同幂等键和 payload 不重复创建。
- [ ] 受管 skill 可安装到 7 个 Agent 路径，用户修改不被覆盖。
- [ ] 所有 Agent 不依赖浏览器或 MCP。

## Out of Scope

- 创建需求。
- 浏览器 UI/Playwright。
- WitOps 协议和状态机实现。
- 集中审计存储。

## Dependencies

- 前置：`11-30-witops-create-api`。
- 下游：`11-30-witops-agent-audit` 记录 CLI/API 阶段。
