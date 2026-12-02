# 设计：ctx.external 与命名空间白名单

## 边界

- 插件只调 `ctx.external.*`，不自己拼 HTTP；宿主在进程内直接访问 team DB。
- 命名空间归属由 `plugin.json.externalNamespaces` 声明，宿主逐次校验；未声明即 403。
- 权限：读需 `external:read`，写需 `external:write`；`validateManifest` 强制「声明命名空间必须同时声明 external:read」。

## 错误映射

- 越界命名空间 → `PERMISSION_DENIED(1001)`
- 平台冲突 → `EXTERNAL_REF_CONFLICT(1014)`
- 其他平台错误 → `EXTERNAL_UNAVAILABLE(1012)`

## 测试策略

`Object.create(PluginSupervisor.prototype)` 注入临时 DB（`makeWorkspace()` 提供 databaseFile），断言越界、owner_plugin_id 记录、冲突映射、unbind 生效。
