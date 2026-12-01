# WitOps 需求关联任务/Bug API 总体设计

## 1. 架构

```text
编码 Agent
  → witops-workitem skill
  → Node CLI
  → plugin-agent-api.json
  → 客户端 witops-core loopback API
  → story.byCode 读取需求上下文
  → task/save + flow
    或 bug/save + flow（产品/项目模式）
  → nodeTask/detail 核验
  → Trellis task.json.meta.witops
  → 脱敏审计上传 Team Board
```

不使用浏览器 UI、Playwright 或 MCP。

## 2. 子任务

### API

`11-30-witops-create-api`

- 需求号解析和字段派生。
- 任务/Bug 预检、幂等创建、流程、核验。
- 本项目 loopback 暴露、登录、关联写回和 requestId。

### Skill

`11-30-witops-agent-skill`

- 平台无关 skill + CLI。
- 自动安装到 7 个 Agent 技能根。
- 用户确认、错误引导和 API 编排。

### Audit

`11-30-witops-agent-audit`

- 本机脱敏队列和离线补传。
- 设备凭据上传。
- Team Board 聚合存储、现有管理员审计查询和 30 天保留。

## 3. 冻结契约

### 发现文件

```json
{
  "schemaVersion": 1,
  "plugins": {
    "witops-core": {
      "url": "http://127.0.0.1:<port>/s/<secret>/witops-core/agent",
      "token": "<per-host token>"
    }
  }
}
```

### API

- `GET /status`
- `GET /requirements/:code`
- `GET /catalog/*`
- `POST /preview`
- `POST /create`
- `GET /operations/:key`
- `POST /operations/:key/link`

### 类型范围

- Task：产品/项目模式。
- Bug：产品/项目模式，项目模式需先完成真实契约验证。
- Requirement：创建不支持。

### Trellis 关联

成功结果写 `task.json.meta.witops`，至少包含：

- `type/typeName`
- `businessId/code/url`
- `source=agent-api`
- `storyId/storyCode`
- `idempotencyKey`
- `syncStatus`

## 4. 登录和引导

- skill 先检查插件启用。
- 插件未登录时提示打开现有 WitOps 面板。
- Agent API 只使用插件内部登录态，不接收密码/token。
- CLI 不直接访问 WitOps。

## 5. 审计

- API 每步生成 requestId。
- 阶段：status、requirement_resolved、preview、saving、saved、flow、verify、linked。
- 客户端队列可离线补传。
- Team Board 复用 `audit_event`，action=`witops_agent_api_call`。
- 只保留该 action 30 天。

## 6. 验证

- API：产品/项目任务、产品/项目 Bug、流程失败恢复、幂等、meta 写回。
- Skill：全命令、登录错误、7 个 Agent 路径。
- Audit：设备鉴权、幂等、离线补传、30 天清理。
- 最终三方联调：`R... → task/bug → T/B → meta.witops → audit`。

## 7. 回滚

- 禁用插件停止 Agent API。
- 删除发现文件阻止 CLI。
- 不涉及数据库破坏性迁移，除 Team Board audit 唯一索引升级。
- Playwright runtime 任务不属于本功能，未实施。

## 8. 风险

- 项目模式 Bug 当前高层封装未回归，必须先捕获真实 UI 请求并验证成功，不能直接照搬产品模式 payload。
- 保存与流程启动不是单事务。
- 自动安装 skill 修改多个 Agent 目录，必须冲突保护。
- 设备凭据进入本机宿主必须受临时文件和内存边界保护。
