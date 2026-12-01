# WitOps 任务/Bug API Skill 设计

## 1. 结构

```text
witops-workitem/
├── SKILL.md
├── references/api.md
└── scripts/witops-agent.mjs
```

## 2. Skill 流程

1. `status` 检查插件启用和 WitOps 登录。
2. 缺少 `R...` 时停止。
3. `requirement --code R...` 获取模式、模块、人员、排期和 storyId。
4. `catalog` 补齐 task/bug 字典。
5. 生成 payload 文件并 `preview`。
6. 展示字段来源、缺失字段和需求摘要。
7. 用户确认后 `create --confirm`。
8. `result` 核验 T/B 编号、所属需求和关键字段。
9. 检查 Trellis link 状态。

产品/项目模式 Bug 使用同一 preview/create 流程；API 根据需求模式选择 payload。

## 3. CLI

```text
witops-agent.mjs status
witops-agent.mjs requirement --code R35888
witops-agent.mjs catalog projects --kind product|project
witops-agent.mjs catalog modules --product-id <id> | --project-id <id>
witops-agent.mjs catalog users --query <q>
witops-agent.mjs catalog dictionaries --kind task|bug
witops-agent.mjs preview --file payload.json
witops-agent.mjs create --file payload.json --confirm \
  --idempotency-key <key> --payload-hash <hash>
witops-agent.mjs result --idempotency-key <key>
witops-agent.mjs link-retry --idempotency-key <key>
```

退出码：

- 0 成功
- 2 参数
- 3 插件不可达
- 4 未登录
- 5 可重试业务状态
- 6 终态失败

## 4. 跨 Agent 安装

- 映射 7 个 Board 支持 Agent 技能根。
- 受管 marker 包含 plugin/skill/version/file hashes。
- 只更新未被修改的受管文件；冲突不覆盖。
- `.agents/skills` 多 Agent 共享，内容必须一致。

### 4.1 初始化时机

技能同步是幂等 reconcile，不依赖一次性安装动作：

1. `witops-core` 插件首次启动/重新启用时立即同步。
2. `repositories.changed` 事件触发时同步。
3. 插件运行期间每 5 分钟轻量扫描一次，用于发现项目后来新增的 Agent 目录。
4. 技能/插件版本变化后，下一次 reconcile 更新受管文件。

对已有客户：

- Board 升级后无需手工迁移；用户启用/再次启动 `witops-core` 时自动检查。
- 已关联项目逐个安装到当前存在的 Agent 技能根；没有 Agent 目录时跳过，不创建平台专属配置。
- 后续通过 Board 为项目新增 Agent 时，周期 reconcile 会补齐 skill。
- 插件停用期间不修改技能；重新启用后自动收敛。

## 5. 文件

| 文件 | 改动 |
| --- | --- |
| `plugins/witops-core/agent-skill/witops-workitem/**` | skill、CLI、API 参考 |
| `plugins/witops-core/index.js` | 启动/仓库变化同步技能 |
| `plugins/witops-core/plugin.json` | `agent-skills:write` |
| `packages/shared/trellis-agent-tools.js` | 技能根映射 |
| `packages/server/plugins/agent-skill-service.js` | 受控安装 |
| `packages/server/plugins/runtime.js` | repositories.changed |
| `packages/server/plugins/supervisor.js` / `sdk.js` | RPC |
| `plugins/witops-core/index.js` | 启动、仓库变化、5 分钟 reconcile |

## 6. 验证

- CLI mock API 全命令。
- 未启用、未登录、产品/项目 Bug、flow 失败。
- 7 个路径映射、去重、更新、冲突。
- skill frontmatter 和平台无关性。
