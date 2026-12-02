# 插件重构：共享测试脚手架

## Goal

在 `packages/test-support/` 增加插件 manifest 与启动握手 helper，把各插件 `test/manifest.test.js` 中重复的样板收敛到共享实现，同时保留每个插件自己的差异化断言。

## In Scope

- 新增 `packages/test-support/plugin-manifest.js`。
- 提供 manifest 读取、基础字段校验、capability 校验、插件启动/列表/面板查询 helper。
- 迁移 `a2a-intake`、`accounts-core`、`acp-dispatch`、`jenkins-ops`、`scenario-copilot` 的 manifest 测试。
- 更新 `packages/test-support/package.json`（如需要）与相关测试。

## Out of Scope

- 不修改插件运行时、manifest 内容、路由、capability 或面板行为。
- 不引入新的测试框架或 DOM 测试依赖。
- 不迁移 `witops-core` / `witops-workbench` 的领域测试（它们暂无 manifest 样板）。
- 不做插件目录拆分。

## Requirements

### R1 manifest 读取

提供 `readPluginManifest(pluginDir)`：读取 `plugin.json`，返回解析后的对象；文件缺失或 JSON 非法时抛出带路径的错误。

### R2 基础字段校验

提供 `assertPluginManifest(manifest, { pluginDir, expected })`，至少校验：

- `manifest.id` 与目录名一致；
- id 符合 `^[a-z][a-z0-9-]{1,31}$`；
- `apiVersion === 1`；
- `version` 符合 semver 前缀；
- `name`、`description` 非空；
- 声明 `panels` 时必须包含 `panels` 权限；
- `expected.permissions`、`expected.provides`、`expected.requires` 可逐项断言。

### R3 capability 校验

提供 `assertManifestCapability(manifest, name, methods)`：校验 capability 存在、版本存在、方法及 access 符合预期。

### R4 启动上下文

提供 `startPluginTestContext({ id, module, config, hostVersion })`，返回：

- `harness`、`http`、`state`、`plugin`、`panels`；
- `getJson(path)`、`getText(path)`、`cleanup()`；
- 启动失败时错误包含 `state.lastError`。

### R5 迁移现有测试

迁移上述 5 个 manifest 测试，删除重复的 harness 启动/列表查询样板；保留每个插件的差异化断言（例如 jenkins 默认地址、scenario 空大纲、accounts 面板文案）。

### R6 行为不变

helper 只服务测试，不进入插件运行时；迁移前后测试数量与断言语义不减少。

## Acceptance Criteria

- [ ] `packages/test-support/plugin-manifest.js` 提供 R1–R4 的导出。
- [ ] 5 个 manifest 测试使用 helper，差异化断言仍保留。
- [ ] `yarn test --scope=plugins --file=manifest` 0 fail。
- [ ] 未修改任何插件运行时文件或 manifest。
- [ ] 未引入新依赖。

## Verification

```bash
yarn test --scope=plugins --file=manifest
node_modules/.bin/oxlint plugins packages/test-support
```

## Notes

- 该任务是 `accounts-core` 试点前的依赖；helper API 以够用为原则，不追求通用测试框架。
- 真实 ACP 用例仍按现有条件 skip。
