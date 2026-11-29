---
mode: independent
agent: trellis-check
session: 01a226e5-dd68-7490-9306-3740bffa572c
base: fe609c3d9f8e9f7d97dee9659c5216bd7ea3cda2
scope: packages/server/python.js
diff: sha256:cb926b41c08bc8b1fb5549f5bc98263c78de754a0dbc1092577f5a2895b61cf9
---
# 独立检查报告：修复 Python 启动器解析未透传环境

## 结论

实现与 PRD 一致，未发现需要修改的代码问题。唯一产品代码改动是在
`packages/server/python.js` 的 `execFileSync` 选项中补传 `env`，直接修复了
`resolvePyLauncher(env)` 只读取注入 `SystemRoot`、却仍通过宿主环境解析 `py` 的问题。

## 核对结果

- 候选顺序、超时、Windows 隐藏窗口、输出解析、`py -3` 直接回退和
  `PYTHON_UNAVAILABLE=1011` 语义均未改变。
- 现有 `packages/server/test/actions.test.js:223` 用例通过注入空 `PATH` / `SystemRoot`
  精确复现原故障；修复后得到 `code=1011`，无需新增重复测试。
- 改动不涉及 HTTP API、SQLite schema、前端、桌面端、worktree、插件协议或错误码契约。
- 生产默认 `env=process.env`，补传后行为等价；显式注入 env 时才恢复隔离语义。

## 验证

- `yarn test --scope=server --file=actions.test.js`
  - 13 tests / 13 pass / 0 fail。
- `yarn test --scope=server --file=python-runtime.test.js`
  - 14 tests / 3 pass / 11 skip / 0 fail；跳过项均为 Windows 上既有 POSIX 条件用例。
- `yarn test --scope=server --file=team-release.test.js`
  - 1 test / 1 pass / 0 fail。
- 完整 server 测试文件，受控串行并发：
  - `node --env-file-if-exists=.env --test --test-concurrency=1 <all packages/server/test/*.test.js>`
  - 567 tests / 554 pass / 13 skip / 0 fail。
- `yarn oxfmt --check packages/server/python.js`
  - 通过。
- `git diff --check`
  - 通过。
- `git ls-files --eol | rg 'i/crlf'`
  - 无匹配。

## 未修复项

- `yarn test --scope=server` 的默认跨文件并发在本机连续两次触发
  `packages/server/test/team-release.test.js` 测试结束后的异步清理竞态，报
  `database is not open`。该文件单独运行稳定通过，完整套件串行运行也稳定通过；
  失败文件不在本次 diff 中，且与同步 `execFileSync` env 参数无调用关系。
- 该竞态超出本任务范围，未修改测试或运行时清理逻辑；远端 CI 仍需作为最终并发门禁。
- 未执行构建或真实 HTTP E2E：本次无 API 契约变化，API E2E 已在
  `api-e2e-report.md` 标记为不适用。