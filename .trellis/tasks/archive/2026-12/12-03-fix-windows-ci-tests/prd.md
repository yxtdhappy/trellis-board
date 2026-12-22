# 修复 Windows CI workflow 测试失败

## Goal

修复 GitHub Actions Windows CI（run `47016660076`，`node tests (windows)` / `Server and web tests`）中失败的 3 处共 7 个测试用例，使全量测试与 overlay 一致性校验在任意日期下均可稳定通过。

## Requirements

1. **修复插件权限边界测试（`packages/server/test/plugin-boundary.test.js`）**
   - 移除对已迁移或已删除文件（`plugins/witops-core/links.js`、`plugins/witops-workbench/index.js`）的硬编码路径引用。
   - 改为动态扫描 `plugins/` 下所有插件目录中的非测试 `.js` 源码，凡使用 `scope: 'all'` 或 `.scope = 'all'` 的插件，均校验其 `plugin.json` 的 `permissions` 中已声明 `tasks:read:all`。
   - 确认测试确实扫描到至少一个使用全量 scope 的插件，避免因路径匹配为空而产生假绿。

2. **修复任务 UID 与外部引用迁移测试的日期硬编码（`scripts/test/task-uid.test.js`）**
   - 移除 4 个测试用例中写死的 `12-01-<slug>` 任务目录前缀。
   - 改为基于 `task.py create` 实际创建的任务目录（或当前运行日期生成的目录名）读写 `task.json`，确保在任意日期运行测试都不再出现 `ENOENT`。

3. **同步 Trellis Kit overlay 脚本（`trellis-kit/overlay/.trellis/scripts/`）**
   - 将仓库中已更新的 `.trellis/scripts/task.py` 与 `.trellis/scripts/common/task_store.py` 同步到 `trellis-kit/overlay/.trellis/scripts/task.py` 与 `trellis-kit/overlay/.trellis/scripts/common/task_store.py`，保持源码与 overlay 字节级一致（且保持 LF 换行符）。

## Constraints

- 不改变 `.trellis/scripts/task.py` 与 `.trellis/scripts/common/task_store.py` 的既有业务逻辑，仅将最新脚本同步到 `trellis-kit/overlay/`。
- 所有修改文件保持 LF 换行符（满足 CI `Check tracked files use LF` 检查）。
- 修改范围内符合项目 Prettier / ESLint 规范。

## Acceptance Criteria

- [ ] `packages/server/test/plugin-boundary.test.js` 全部用例通过，且不硬编码单个插件内部文件路径。
- [ ] `scripts/test/task-uid.test.js` 全部 4 个用例通过，且不再包含硬编码日期前缀。
- [ ] `scripts/test/trellis-kit.test.js` 全部用例通过，`.trellis/scripts/task.py` 与 `.trellis/scripts/common/task_store.py` 和 `trellis-kit/overlay/` 中对应文件字节级一致。
- [ ] 全量测试 `yarn test --scope=all` 通过，且修改文件通过格式化、ESLint 与 LF 检查。
