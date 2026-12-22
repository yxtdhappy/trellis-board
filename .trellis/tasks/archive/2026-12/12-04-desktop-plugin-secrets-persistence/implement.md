# 实施与验证计划

1. 用户确认最终 PRD 后，由主会话启动任务；遵守提交确认规则，禁止 task.py start 隐式产生未经授权的提交。先检查脚本实际开关。使用 Trellis implement 子代理实施、check 子代理独立检查。
2. 读取最新相关 specs、检查 dirty state 和所有 secrets 消费方，完成共享存储注入与父子进程通信设计的代码级确认。
3. 实现当前 scope 的 DPAPI 原子读写与串行变更；接通 get/set/delete、启动 secret 配置引用、ready 前请求处理和明确失败传播。
4. 调整启动、重载、停止、切号的凭据生命周期；补齐旧文件迁移和失败保留；更新所需运行时资产清单。
5. 增加针对性回归：保存成功后重启、覆盖密码后重启、清除后重启不复活、插件重载、两 key 并发写、跨用户/服务器隔离、写失败/解密失败、旧格式迁移、ready 前读取。仅用虚拟凭据与项目内隔离测试目录。
6. 验证当前 package scripts 后执行 Node 针对性测试：node --test packages/server/test/plugin-secrets.test.js packages/desktop/test/plugin-host.test.js plugins/accounts-core/test/index.test.js plugins/witops-core/test/accounts-integration.test.js；新增测试随所在包加入。
7. Rust 使用 cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml plugin_host，并运行相关新增模块测试；对改动 Rust 做 rustfmt，对改动 JS/JSON/Markdown 使用项目 Prettier，存在对应 ESLint 配置时运行定向 ESLint；按包规范执行必要类型检查。不得使用 LSP 验证。
8. 加载 trellis-api-e2e：使用最新本机真实插件宿主和隔离数据进行保存→读取→宿主重启→再读取，记录请求、日志、持久结果于 api-e2e-report.md；认证使用测试宿主凭据，不索取/输出真实 WitOps 密码。
9. Windows 客户端验收：新版客户端设置统一账号密码→WitOps 登录→完整退出重启→仍可解析凭据并在会话失效后重新登录；验证插件停用再启用。真实用户密码由用户输入，无法完成则明确标记未验证，不用单测替代。
10. 更新 specs 中共享 secrets 与 DPAPI 持久化契约；生成 implementation-report.md 和独立 check-report.md。汇报范围与验证结果，等待用户明确提交确认。确认前不 git add/commit，不发布、不归档。

验收不要求保持外部平台 token 永不过期；要求密码持久可用且现有重新登录路径能使用它。构建、完整测试和现场 UI 验证若未执行必须单独注明。
