# 插件重构：收尾与验证

## Goal

在所有插件拆分完成后清理死代码与 lint 告警，复核静态指标，运行最终全量测试与 lint，记录回滚点与最终验证结果。

## In Scope

- 清理 `witops-core`、`witops-workbench` 等插件的跨文件重复与死代码。
- 清理未使用变量/导入、重复对象键、控制字符正则等 oxlint warning。
- 复核重复代码、超大文件、超大函数指标相对基线的下降。
- 最终运行 `yarn test --scope=plugins` 与 `node_modules/.bin/oxlint plugins`。
- 更新 `plugins/README.md` 仅当目录规则需要修正时。
- 记录最终验证结果与回滚点。

## Out of Scope

- 不新增功能、不改 UI 文案/布局/默认值。
- 不修改路由、capability、事件、错误码、manifest。
- 不引入 TypeScript/Vue/React/构建器/ES module 面板。
- 不提交业务代码（用户 review 前）。

## Requirements

### R1 清理

- 删除拆分后不再使用的旧文件、临时 facade、未引用导出。
- 合并剩余跨文件重复；确认没有跨插件直接 import。
- 修复 lint warning，不通过 disable 注释掩盖。

### R2 指标复核

- 对比 `baseline.md` 的重复代码、超大文件、超大函数数量。
- 记录仍存在的超大文件/函数及理由；目标插件 `index.js`/`panel/app.js` ≤150 行。
- 记录所有插件的路由数、capability 方法数与基线一致。

### R3 最终验证

- `yarn test --scope=plugins` 0 fail；真实 ACP 用例按现有条件 skip。
- `node_modules/.bin/oxlint plugins` 0 error。
- 面板资源 200 冒烟全部通过。
- `git status` 显示待 review 的代码改动，且没有业务代码 commit。

### R4 文档

- 仅当实际目录规则与 `plugins/README.md` 不一致时更新 README。
- 不写入本地绝对路径、扫描工具名称或真实环境信息。

## Acceptance Criteria

- [ ] 旧文件/死代码/未使用导出已清理。
- [ ] oxlint 0 error；warning 已清理或记录理由。
- [ ] 静态指标相对基线下降，未达标项有说明。
- [ ] 最终 `yarn test --scope=plugins` 0 fail。
- [ ] 最终 `oxlint plugins` 0 error。
- [ ] 面板资源 200 冒烟全部通过。
- [ ] 代码保持未提交状态等待 review。

## Verification

```bash
yarn test --scope=plugins
node_modules/.bin/oxlint plugins
git status --short
```

## Notes

- 该任务是最终 gate；未通过时不得把父任务标记完成。
- 允许真实 ACP 用例按现有条件 skip，但必须在结果中记录。
