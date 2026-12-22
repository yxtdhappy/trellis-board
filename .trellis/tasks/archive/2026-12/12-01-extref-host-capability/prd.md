# PRD：宿主能力 ctx.external 与 namespace 白名单

父任务：`12-01-external-ref-primitive`。范围：`packages/server/plugins/sdk.js`、
`packages/server/plugins/protocol.js`、`packages/desktop/plugin-host/host.mjs`、插件 manifest 校验。

## 背景

插件不能自拼服务端 HTTP（无凭据、无审计主体）。需要宿主以能力形式转发，并把
「插件只能操作自己声明的 namespace」变成硬约束。

## 范围

1. `ctx.external = { claim, find, list, release, unbind, repoint }`，参数见父任务 `design.md` §7。
2. 转发：宿主用 agent 凭据调用服务端，注入 `ownerPluginId`；超时 `claim` 10s、`find/list` 5s。
3. manifest：`plugin.json.externalNamespaces: string[]`；宿主校验前缀归属，
   越界返回 `EXTERNAL_NAMESPACE_FORBIDDEN`。
4. `protocol.js` 增加 `external` 方法组与权限映射（`external:read` / `external:write`）；
   未知方法保持现有报错形态。
5. 离线降级：宿主不可达时抛 `EXTERNAL_UNAVAILABLE`，由插件决定回退策略。

## 验收

| # | 验收 |
|---|---|
| AC1 | 声明 `externalNamespaces: ["witops@prod"]` 的插件 `claim` 成功，返回 `linkId`/`state` |
| AC2 | 调用 `witops@test` 或被其它插件声明的 namespace 得 403，且审计记录插件 id |
| AC3 | `claim` 超时返回 `EXTERNAL_UNAVAILABLE`，不抛未捕获异常 |
| AC4 | 未申请 `external:write` 的插件调用写方法被拒绝 |
| AC5 | 能力转发使用 agent 凭据（服务端审计 actor 为 agent，不是插件） |
| AC6 | 现有插件无 `externalNamespaces` 时行为不变（不新增能力调用） |

## 依赖 / 不做

- 依赖 `12-01-extref-server-api`。
- 不开放数据库/文件系统直读能力；不做插件间能力互调扩展。
