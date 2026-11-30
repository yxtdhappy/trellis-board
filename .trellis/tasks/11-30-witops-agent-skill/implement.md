# WitOps 任务/Bug API Skill 实施计划

## 前置条件

- `11-30-witops-create-api` API 契约冻结。
- 产品/项目模式 Bug 的 payload 契约已冻结。

## 实施顺序

### M1 技能根映射与安装

1. 在共享模块增加 7 个 Agent 技能根。
2. 新建受控 `agent-skill-service`。
3. 实现 marker、哈希、冲突和原子写。
4. 插件启动、仓库变化和 5 分钟 reconcile 同步 skill。

### M2 Skill 与 CLI

1. 新增 `SKILL.md` 和 API reference。
2. 实现 status/requirement/catalog/preview/create/result/link-retry。
3. 实现 JSON/Markdown 输出和退出码。
4. 产品/项目模式 Bug 使用同一 CLI 流程。

### M3 测试

1. mock API 覆盖全命令。
2. 覆盖插件未启用、未登录、错误参数、flow/verify/link 可重试状态。
3. 临时仓库覆盖 7 个技能根和冲突。
4. 检查 skill 不含平台专属命令。

## 验证命令

```powershell
node --test packages/shared/test/trellis-agent-tools.test.js
node --test packages/server/test/agent-skill-service.test.js
node --test plugins/witops-core/test/agent-skill.test.js
node --test plugins/witops-core/test/agent-cli.test.js
```

## 风险点

- 不得覆盖用户 skill。
- `.agents/skills` 共享内容必须 byte-identical。
- CLI 不保存发现 token 或 WitOps 凭据。
