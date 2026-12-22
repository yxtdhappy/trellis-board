# 已确认的根因与现场证据

## 复现

2026-12-04 北京时间，用户在客户端 0.5.28 保存统一账号密码并登录 WitOps，然后重启客户端：
- 11:35:48：accounts-core 记录账号密码已更新、凭据已解析。
- 11:35:52：witops-core 记录平台登录成功。
- 11:36:17：新宿主启动，witops-core 在 startup 立即报账号未设置密码。
- 本机当前用户 scope 中 secrets.json、secrets.dpapi 均不存在，plugins.secrets.key 存在。
仅记录状态与时间，不复制密码、token、密钥或用户运行数据到任务目录。

## 代码链路

- plugins/accounts-core/server/services/accounts.js:169：savePassword 调用 ctx.secrets.set。
- packages/server/plugins/supervisor.js：secrets/set 调用 writeSecretRef；secrets/get 每次 loadSecretsFile。
- packages/server/plugins/secrets.js：AES-GCM 加密写入宿主指定的 secrets 文件。
- packages/desktop/src-tauri/src/plugin_host.rs：向 Node 注入 secrets.json 路径；stop、prepare_secrets、ready 和 reload 都存在删除；prepare_secrets 仅从 secrets.dpapi 恢复。
- protect_secrets 仅有测试调用，未接入插件保存链路。
- accounts.js:248：读取异常被转换为空密码，再显示账号未设置密码。
- WitOps 的缓存密码/持久会话可暂时掩盖问题，重启后无法恢复密码。

## 原始设计

- .trellis/tasks/archive/2026-11/11-20-desktop-local-plugin-host/design.md：加密凭据按服务器和用户隔离。
- .trellis/tasks/archive/2026-11/11-20-desktop-plugins-zero-config/prd.md:34：统一账号通过 DPAPI/加密 secrets 保存。
- .trellis/spec/desktop/tauri-commands/index.md:591：持久保留 secrets.dpapi，ready 后删除临时解密文件。
- 提交 4b7ac36f 已包含清理逻辑，protect_secrets 注释为供后续设置界面写入。
- 原任务仅记录 DPAPI 往返测试通过，绿色包实机验收未执行，不能视为跨重启持久化验证。

## 当前边界

当前工作区已有 .gitignore 和 .trellis/.kit-version 改动，非本任务所有，保持原状。
本任务未获得代码提交授权；不得暂存、提交、发布或修改用户真实凭据。后续 task.py start 如默认自动提交，需遵守用户 Git 规则，使用脚本支持的非提交状态转换并记录原因，不以任务启动绕过提交确认。
