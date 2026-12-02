# PRD：测试矩阵、文档与灰度回滚

父任务：`12-01-external-ref-primitive`。收口子任务。

## 背景

外部引用涉及服务端派生、宿主转发、插件读写三层，必须有一致的验证证据与可回退路径，
否则出问题时只能改代码。

## 范围

1. 测试矩阵（父任务 `design.md` §10）补齐：服务端派生/并发/TTL/权限，宿主能力转发与越界，
   插件三源与离线补账，端到端双客户端并发导入。
2. spec 更新：`plugin-runtime` 能力表与 manifest 字段、`desktop-realtime-sync` 派生契约、
   新增或更新服务端 API 条目；`.trellis/spec/` 内不出现「provider 枚举」表述。
3. 文档：`plugins/witops-core/README.md` 增「关联与冲突处理」，服务端 API 文档加 six 路由示例。
4. 灰度开关与回滚演练：`TRELLIS_EXTERNAL_REFS` + `TRELLIS_WITOPS_LINKS` 四种组合逐一验证。
5. 一键对账脚本：输出「文件有服务端无」「服务端有文件无」「多任务冲突」三张表。

## 验收

| # | 验收 |
|---|---|
| AC1 | 端到端用例：两个 agentId 并发导入同一工作项，一成一冲突，冲突方 UI 正确 |
| AC2 | 四种开关组合的行为与文档一致（含 `off` + `file` 完全回退旧流程） |
| AC3 | 对账脚本在样例库上输出与人工核对一致 |
| AC4 | `node scripts/test.mjs --scope=plugins` 与 `node --test packages/server/test/*.test.js` 全绿 |
| AC5 | 回滚演练记录（执行步骤 + 校验点）写入任务 `check-report` |
| AC6 | spec/README 中不再描述 `provider` 枚举，改为 namespace 语义 |

## 依赖 / 不做

- 依赖父任务其余全部子任务。
- 不做性能压测（单团队规模 < 5k 关联，足够）；不做数据看板。
