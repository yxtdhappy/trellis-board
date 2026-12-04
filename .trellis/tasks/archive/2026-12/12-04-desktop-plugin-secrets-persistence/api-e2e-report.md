# 本地插件宿主 API E2E

## 场景与执行环境

2026-12-04，Windows，本仓库最新 Node host.mjs + Rust plugin_host::secrets::serve + Windows CurrentUser DPAPI。
测试文件：packages/desktop/src-tauri/src/plugin_host/secrets_e2e.rs。
命令：初始化 vcvars64 后 cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml plugin_host。
最终结果：12/12 通过，测试 9.49s，其中 real_host_password_restart_e2e 通过。

## 请求、日志与持久化证据

使用项目内 .tmp-secrets-e2e-UUID 隔离 scope，开启 accounts-core，并使用测试专用本地面板 secret。所有凭据为虚拟测试数据，没有连接真实 WitOps 或修改用户数据。

1. POST /s/<test-panel-secret>/accounts 创建隔离账号；POST /accounts/password 保存测试密码。HTTP 成功且 ok=true。
2. accounts-core.log 出现账号密码已更新；断言日志不包含测试密码。
3. 读取 secrets.dpapi：原始文件不含测试密码，经真实 DPAPI 解密后 refs 包含保存值；密码特意使用 enc:v1 前缀测试原始值语义。
4. 再次 POST /accounts/password 覆盖为新测试密码；终止整个测试宿主进程树并重启。GET /accounts 返回 hasPassword=true，DPAPI 解密值为最新密码。
5. DELETE /accounts/password 清除；再次终止宿主、重启。GET /accounts 返回 hasPassword=false。
6. 断言无 secrets.json 遗留，停止测试宿主，移除隔离目录。

## 结论与边界

真实父子进程管道在 ready 前可处理读取；保存返回前已持久化；完整宿主重启保持密码；主动清除跨重启保持缺失。
这验证本地共享凭据持久化，不覆盖 Tauri 窗口 UI、真实外部 WitOps 会话过期重新登录，后者仍需新版客户端现场验收。
