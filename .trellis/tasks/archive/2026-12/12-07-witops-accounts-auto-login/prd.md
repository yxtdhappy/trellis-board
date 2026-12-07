# witops-core 统一账号自动登录

## Background

`accounts-core` 已经配置了 WitOps 统一账号（实测 `/credentials` 返回 `source: "accounts"`、`username: "Z0328"`、`hasPassword: true`），但 `witops-core` 面板仍显示“请先在面板登录 WitOps 账号，再查看任务”。

根因是两套凭据没有打通：

- `accounts-core` 只通过 `accounts.credentials` capability 把账号密码提供给 `witops-core`；
- `witops-core` 的 `refreshAccounts()` 只把凭据写进 `config.credentials`，用于创建任务；
- 读任务列表依赖宿主 session（`ctx.currentCredential()`），而宿主 session 只在面板 `POST /session` 或 capability `auth.login` 时建立；
- 因此 `/auth` 仍是 `online: false`，面板渲染登录框，列表请求报 `missing-credentials`。

## Goal

当 `accounts-core` 已提供可用的账号密码、且宿主当前没有 WitOps session 时，面板加载自动完成一次登录并建立宿主 session；用户显式退出后，本次宿主进程不再自动登录。

## Requirements

### R1 插件侧自动登录入口

- 新增插件路由 `POST /session/auto`，仅供宿主调用。
- 路由使用 `refreshAccounts()` 得到的 `accountCredential`（账号 + 密码）调用现有 `session.login()`，返回 `{ token, account, userId }`。
- 不返回密码；`/credentials` 仍只暴露账号和 `hasPassword`。
- `accountCredential` 为空时，路由返回明确的 4xx（统一账号未配置/不可用），不抛出未捕获异常。

### R2 宿主侧自动登录

- `packages/desktop/plugin-host/local-session.mjs` 在 `GET /session` 且没有 session 时：
  1. 先按现有逻辑尝试“记住密码”恢复；
  2. 仍无 session 时，调用插件 `/session/auto`；
  3. 成功则用返回的 token 调用 `sessions.create()`，写入 `local-sessions.json`；
  4. 返回 `online: true`，面板不接触 token。
- 自动登录失败（账号未配置、插件未就绪、平台拒绝）时返回 `online: false`，面板保持现有手动登录表单。
- 不自动保存密码；自动登录产生的 token 按现有 `local-sessions.json` 持久化策略处理。

### R3 显式退出抑制

- 面板 `DELETE /session` 时，除清除 session 外，在宿主进程内记录 `userId + pluginId` 的“已显式退出”标记。
- 同一宿主进程内后续 `GET /session` 不再自动登录；用户仍可手动登录。
- 宿主重启后标记清空，下一次面板加载可以重新自动登录。

### R4 不自动重试失效会话

- 已建立 session 后平台返回 401/403，仍按现有逻辑提示“登录状态已失效，请重新输入密码”，不自动重登。
- 自动登录只发生在“当前没有 session”的加载路径，不在每次业务请求失败时重试。

### R5 面板行为

- 自动登录成功后，`GET /session` 返回 `online: true`，现有 `load()` 正常拉取列表，不再显示登录框。
- 自动登录失败时，登录框、账号输入、手动登录、记住密码逻辑保持现状。
- 可选：面板在自动登录成功后显示一次“已使用统一账号登录”的提示；不改变现有 `auth` 状态结构。

### R6 兼容与范围

- 不修改 `accounts-core` 的业务逻辑和凭据格式。
- 不新增密码落盘；不把 token 暴露给面板。
- 保留现有手动登录、记住密码、token 持久化、退出登录行为。
- 不处理 Windows 打包/DLP 问题；该问题独立。

## Acceptance Criteria

- [ ] 配置好 `accounts-core` 的 WitOps 账号密码后，打开 `witops-core` 面板，`GET /session` 返回 `online: true`，任务列表正常加载，不再显示“请先在面板登录 WitOps 账号”。
- [ ] `GET /credentials` 仍只返回账号、`hasPassword`、来源，不返回密码或 token。
- [ ] 面板点击“退出”后，`GET /session` 返回 `online: false`；同一宿主进程内刷新面板不会再次自动登录；手动登录仍可用。
- [ ] 宿主重启后，无 session 时再次打开面板可以自动登录。
- [ ] `accounts-core` 未配置/未运行时，自动登录返回失败，面板显示手动登录，不出现循环重试或未捕获错误。
- [ ] 已有 session 过期（401/403）时只提示重新登录，不自动重试。
- [ ] 新增/更新测试覆盖：插件 `/session/auto`、宿主自动登录成功/失败/退出抑制、现有手动登录与记住密码回归。
- [ ] 相关包测试通过：`plugins/witops-core`、`packages/desktop/plugin-host`（以及受影响的 `packages/server` 测试）。

## Notes

- 宿主必须拦截 `/session/auto`，不能让面板直接拿到插件返回的 token；面板只调用宿主 `/session`。
- 自动登录只在 `GET /session` 的“无 session”分支执行，避免每次业务请求都触发登录。
- 该任务只修自动登录，不改上一任务已完成的 client-only / 删除 Team 宿主范围。
