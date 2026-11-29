# 实施报告：修复 Python 启动器解析未透传环境

日期：2026-11-29

## 改动文件

- `packages/server/python.js`

## 决策与实现

`resolvePyLauncher(env)` 已使用调用方传入的 `env.SystemRoot` 选择 `py.exe`，但探测命令
`execFileSync('py', ['-3', '-c', ...])` 没有收到同一个 `env`，因此注入空 `PATH` 时仍会
通过宿主 `process.env` 找到并执行 Python。

本次在 `execFileSync` 的选项中补传 `env`。候选顺序、超时、Windows 隐藏窗口、输出解析、
spawn 回退和 `PYTHON_UNAVAILABLE=1011` 语义均未改变。

现有 `packages/server/test/actions.test.js` 中失败的环境透传用例已准确覆盖该缺陷，因此
没有新增重复测试或修改测试代码。

## 验证

```text
yarn test --scope=server --file=actions.test.js
→ tests 13, pass 13, fail 0

yarn test --scope=server --file=python-runtime.test.js
→ tests 14, pass 3, skipped 11 (Windows 上既有 POSIX 条件用例), fail 0

yarn test --scope=server
→ tests 567, pass 554, skipped 13, fail 0

yarn oxfmt --check packages/server/python.js
→ All matched files use the correct format.

git diff --check
→ 通过
```

## 风险与未覆盖项

- 没有执行构建，遵守任务要求；本次仅新增一个原生子进程选项，没有接口或数据迁移。
- 没有 API 契约变化，API E2E 不适用；完整 server scope 已覆盖真实 `task.py` 创建任务路径。
- Windows 上 `python-runtime.test.js` 的部分 POSIX 条件测试继续跳过，这与既有测试设计一致。
