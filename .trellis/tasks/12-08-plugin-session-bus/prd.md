# 插件会话总线：单一持有者、失效广播与一键重连

## Background

WitOps 是单会话平台：任何一次新登录都会吊销此前签发的 token。当前实现把 token 按「插件 × 宿主实例」私有保存在
`local-sessions.json`，并且只在「完全没有会话」的加载路径自动登录：

- 凭据流转是通的：`plugins/accounts-core/server/routes/credentials.js` 注册 `accounts.credentials`，
  `plugins/witops-core/server/services/core.js:97` 用它拿账号密码；
- 会话流转没有：token 落在宿主（`packages/desktop/plugin-host/local-session.mjs`），
  不回写 accounts-core，不广播失效，也不跨宿主实例共享；
- 平台 401/403 只被 `plugins/witops-core/server/services/host-auth.js` 的 `expired()` 翻成一句文案
  「WitOps 登录状态已失效，请重新输入密码」，`GET /session` 仍返回 `online:true`；
- `12-07-witops-accounts-auto-login` 的 R4 明确「已建立 session 后 401/403 不自动重登」，于是横幅卡死。

2026-12-08 引入「每页一个 plugin-host」后问题被放大：4517（4401）与 4516（4403）各持一份 token，
任何一页登录都会踢掉另一页。实测（2026-12-08 12:05）：

```
4517 /mine → 401 {"code":1001,"detail":{"reason":"connection-lost"}}
4516 /mine → 401 同上
4517 /session → online:true, expiresAt 13:08Z       ← 谎报在线
4516 /session → online:true, expiresAt 14:19Z       ← 两次登录互踢的痕迹
两个 /auth    → credentialSource:"accounts", accountsError:null   ← 统一账号可用
```

即：资源粒度（每个账号唯一 token）与存储粒度（每插件每实例一份）不一致，缺一条让会话在插件/实例之间流转的契约。

## Goal

把第三方平台会话收敛为**单一持有者**，并提供失效广播与用户可控的一键续期，使：

1. 同一本地账号在多页面/多插件宿主之间**共用一个会话**，不再互相吊销；
2. token 失效时页面能立刻知道（`/session` 不再谎报在线），并给出不需要重新输密码的恢复路径；
3. 其他插件（`jenkins-ops` 等）能查询/上报会话状态，不必各自持 token；
4. 不引入自动重登循环（保留 R4 的初衷：不能反复踢掉用户在平台网页的登录）。

## Requirements

### R1 会话键与共享存储

- 会话记录键改为 `userId + systemId + account`（例如 `kanyifei…|witops|Z0328`），不再以 `pluginId` 为主键；
  插件通过自身清单声明所属 `systemId`（`witops-core → witops`）。
- 存储从每实例 data-dir 的 `local-sessions.json` 迁到跨实例共享文件
  `<shared-sessions-dir>/sessions.json`（默认 `~/.config/trellis-board/plugin-sessions/`，目录与文件 0600，
  原子写 + rename）；同一台机器上的 4516/4517 读写同一份。
- 兼容：首次启动若共享文件不存在，读取旧 `local-sessions.json` 并导入（按 `witops` + account 推导键），
  旧文件保留只读不删；`--shared-sessions-dir` 缺省时仍可用旧路径（见 R7 回滚）。

### R2 单一持有与 token 边界

- token 只存在于宿主进程与共享文件；面板、插件业务接口均不返回 token（沿用现约定）。
- 同一 `userId + systemId + account` 在任一宿主实例登录成功，另一实例立即复用同一记录（读到即用），
  **不再触发第二次登录**。

### R3 失效检测与状态真实性

- 宿主在转发插件响应时识别 `HTTP 401/403` 且 body `detail.reason === 'connection-lost'`
  （其他 reason 如 `missing-credentials` 不算失效）。
- 命中时：把记录标记 `invalidAt/invalidReason`、**保留 account 与历史**（不静默删除），
  并让该记录的 token 不可再用。
- `GET /session` 对失效记录返回 `online:false` + `invalidReason`（新增字段，其余字段不变），
  面板据此显示登录/重连入口，而不是继续显示"已登录"。

### R4 失效广播

- 宿主通过既有事件通道（`/events` SSE + `supervisor.publish`）发布公开事件：
  `session/invalidated`（payload：`systemId`、`account`（掩码）、`reason`、`occurredAt`）与
  `session/renewed`（payload：`systemId`、`account`（掩码）、`expiresAt`）。
- 订阅方（面板、其他插件）收到即刷新状态；事件不携带 token。

### R5 一键重连（用户触发，单次 + 冷却）

- 面板在 `online:false && invalidReason` 时提供「用统一账号重连」动作，调用宿主
  `POST /session` 且 `{ auto: true }`（当前被 404 屏蔽的内部 `/session/auto` 由宿主调用），
  使用 accounts-core 已配置的账号密码换 token，**不要求用户输入密码**。
- 每次失效最多续期一次；同一 `systemId+account` 5 分钟冷却，冷却期内重复请求直接返回 `429`/`cooldown`。
- 仍提供「暂不重连」：用户刚在平台网页登录、不希望被踢时选择；该选择写入记录 `loggedOutAt`
  并抑制自动续期（直到用户手动登录或冷却过期后显式重试）。

### R6 供其他插件使用的 capability

- 新增宿主核心 capability `sessions`（实现说明：原计划由 accounts-core 提供 `accounts.session`，落地改为宿主核心能力，理由见 design.md D4）：
  - `status({ systemId, account? })` → `{ state: 'valid'|'invalid'|'absent'|'logged-out', accountMasked, expiresAt, invalidReason, updatedAt }`
  - `invalidate({ systemId, account, reason })` → `{ ok }`（供插件在自行感知 401 时上报）
  - 不提供 `getToken`：token 只能由宿主在转发请求时注入。
- 权限：沿用 `capabilities:call`；`status` 只读，`invalidate` 需 `capabilities:invoke`。
- `jenkins-ops` 迁移不在本任务范围，仅保证契约可用。

### R7 回滚与开关

- 宿主新增 `--shared-sessions-dir <path>`；传 `--shared-sessions-dir ""` 或环境变量
  `TRELLIS_SHARED_SESSIONS=0` 时退回旧的每 data-dir 存储（互踢回归，用于排障与回滚）。
- 事件与 capability 失败不得影响会话主流程：广播异常只记日志；`sessions` 不可用时宿主照常工作。

### R8 可观测

- 宿主审计日志（`plugin-audit`/`stdout.log`）记录：session 创建、失效、续期、冷却拒绝；
  字段只含掩码账号、systemId、reason、时间，不含 token。
- 面板错误文案区分两种原因：`connection-lost`（被别处登录踢掉，可一键重连）与
  `missing-credentials`（统一账号没配好，去 accounts-core 配置），不再都显示"请重新输入密码"。

## 非目标

- 不做多账号并存（同一 system 只维护一条活动会话）。
- 不把会话共享到远端 Team 服务端（服务端插件默认关闭，见 `.worktree/.agent/docs/50-plugins.md`）。
- 不改 WitOps 平台接口与登录协议，不改 `accounts.credentials` 凭据格式。
- 不自动重登、不做后台轮询续期。
- 不迁移 `jenkins-ops` 等其它插件到新契约（只交付契约与 `witops-core` 首个消费者）。

## 验收标准

1. 4516 上登录一次后，4517 `GET /session` 立即返回 `online:true` 且 `expiresAt` 与 4516 相同；
   两边 `GET /mine` 均 200，期间不接受第二次登录（审计日志只有一条 session 创建）。
2. 用另一处登录把 token 踢掉后，任一宿主 `GET /mine` 返回 401 `connection-lost`；随后
   两个宿主的 `GET /session` 都变成 `online:false` 且带 `invalidReason: 'connection-lost'`。
3. 失效发生后 5 秒内，两个宿主 `/events?topics=session` 都能收到 `session/invalidated`
   （掩码账号，无 token）。
4. 面板点「用统一账号重连」→ `POST /session {auto:true}` 返回 200，两边 `/session` 回到 `online:true`、
   `GET /mine` 200；期间无需输入密码；审计记录 `renew`，并广播 `session/renewed`。
5. 冷却期内再次 `auto:true` 返回 429/`cooldown`，且不再向平台发起登录（平台侧登录次数不变）。
6. 显式"退出登录"后：记录的 `loggedOutAt` 生效，两个宿主的 GET `/session` 都返回 `online:false`，
   `auto:true` 被拒绝（`logged-out`），手动 `POST /session {account,password}` 仍可登录。
7. 面板文案：`connection-lost` 显示"连接已断开，可用统一账号重连"，`missing-credentials` 显示
   "统一账号未配置"，不再出现"请重新输入密码"的通用提示。
8. capability：`sessions` `status` 返回状态（无 token 字段）；`invalidate` 后宿主 `/session`
   同步变为 `online:false`；未声明权限的插件调用被拒。
9. `--shared-sessions-dir ""` 回滚：两个实例回到各自 `local-sessions.json`，其余行为不变。
10. 单测通过：`node --test packages/desktop/test/local-session.test.js`、
    `node --test plugins/witops-core/test/`（含新增 auto 用例）、新增 shared-store/capability 用例；
    `yarn workspace @trellis-board/web test`（若动了面板逻辑）与 `bash -n` 不适用（无脚本改动以外部分）。

## Notes

- 现有 `packages/server/plugins/session-store.js` 已是宿主侧会话存储（`createSessionStore`，
  含 `resolve/revoke/statusOf/persistFile`），本任务在其上扩展键与共享路径，不新造并行实现。
- `local-session.mjs` 的 `autoDisabled` 抑制语义保留，但提升为记录级 `loggedOutAt`，跨实例一致。
- 失效检测放在宿主转发层（`host.mjs` 的 `forwardPanel` 之后），不改插件业务路由。
