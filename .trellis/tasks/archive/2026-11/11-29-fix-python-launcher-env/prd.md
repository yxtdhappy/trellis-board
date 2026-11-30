# 修复 Python 启动器解析未透传环境

## Goal

让 `resolvePyLauncher(env)` 在使用 `py -3` 反解真实解释器时严格遵守调用方传入的环境，
从而恢复 `createTask` 的 env 隔离契约，并消除 `v0.5.19` Windows CI 的唯一 Node 测试失败。

## Background

- 失败测试位于 `packages/server/test/actions.test.js:223`。测试向 `createTask` 注入空
  `PATH` 和空 `SystemRoot`，预期抛出 `PythonUnavailableError(1011)`，不得使用宿主环境中的 Python。
- `packages/server/python.js:117` 的 `resolvePyLauncher` 已根据注入的 `env.SystemRoot`
  决定启动器路径，但 `execFileSync('py', ...)` 没有传入 `options.env`。
- 因此 Windows CI 上的 `py` 实际通过宿主 `process.env.PATH` 被找到并执行，测试得到
  `undefined` 而不是 `1011`。
- 生产默认仍以 `process.env` 调用解析器；该缺陷主要破坏显式 env 的隔离语义，但已阻断
  `v0.5.19` 的正式发布门禁。

## Requirements

- R1 `resolvePyLauncher` 的 `py -3` 探测必须把传入的 `env` 交给 `execFileSync`。
- R2 保留现有候选顺序、超时、Windows 隐藏窗口、输出解析及 `py -3` 直接回退行为。
- R3 不新增依赖、配置、数据库迁移或接口字段。
- R4 不修改 worktree、插件协议、桌面客户端和既有错误码 `1011` 的语义。

## Acceptance Criteria

- [ ] 使用空 `PATH`、空 `SystemRoot` 和空 `TRELLIS_PYTHON` 时，`createTask` 不再找到宿主 Python，
      而是抛出 `code === 1011`，且不执行 `task.py`。
- [ ] `packages/server/test/actions.test.js` 的定向测试全部通过。
- [ ] `packages/server/test/python-runtime.test.js` 全部通过，证明候选解析和回退行为未回归。
- [ ] `yarn test --scope=server` 通过，不引入其它服务端回归。
- [ ] 代码差异仅覆盖实现、必要测试或本次任务文档，不包含无关格式化或重构。

## Out of Scope

- 不改变 Python 安装方式或环境门交互。
- 不改变 worktree 标识、归档同步和任务空间生命周期。
- 不重新打 tag、不发布服务端或客户端；这些属于修复验证后的独立发布操作。

## Open Questions

无。
