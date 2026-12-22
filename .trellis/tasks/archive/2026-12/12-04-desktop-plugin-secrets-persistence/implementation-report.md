# 实现报告

## 实现范围

- packages/server/plugins/{runtime,supervisor,config}.js：可选 secretsStore 注入；启动/重载配置 secret 引用与运行时 get/set/delete 都使用同一持久快照，原文件实现仍作为未注入时的路径。
- packages/desktop/plugin-host/secrets.js：父子私有管道关联请求，Node 串行读改写；保存等待 Rust 持久化确认；超时后停用当前适配器；旧 AES 文件只在成功保存后清理，持久文件优先。新文档 encoding=plain 避免合法密码的 enc:v1 前缀被当作旧 AES 值。
- packages/desktop/src-tauri/src/plugin_host/secrets.rs：Windows DPAPI 加解密、校验、既有 ConfigStore 原子替换、进程内写锁与 expected 快照比较；损坏文件不能被覆盖。持续读取 stdout，在 ready 前即可响应凭据请求。
- packages/desktop/src-tauri/src/plugin_host.rs：开启受控 stdin，接入凭据服务，移除启动/停止/重载对权威凭据文件的删除路径；没有新增前端可调用解密命令。
- packages/desktop/src-tauri/build.rs：嵌入新的 secrets.js 运行时资产。
- plugins/accounts-core/server/services/accounts.js：存储读取失败在列表/解析链路明确报错，避免误报未设置密码；错误文案不包含底层敏感信息。
- packages/desktop/test/secrets.test.js、Rust secrets.rs tests、secrets_e2e.rs：增加存储与真实宿主重启回归。E2E 初稿由主会话提供。

## 检查结果

- Node 原针对性测试：23 通过，1 Windows 文件权限用例跳过。
- Desktop host 既有测试 4/4 通过；新增 secrets 测试 7/7 通过。
- accounts-core 错误传播修改后，新 secrets 与 accounts-core 集成合计 15/15 通过。
- Rust 第二轮 cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml plugin_host：12/12 通过，包含 Windows DPAPI 和真实宿主 E2E。
- 最终 Rust 定向验证 12/12 通过（编译 1m32s，测试 9.49s），包含 null 解密载荷拒绝覆盖、密码覆盖后重启读取最新值和 secrets.js 嵌入清单断言；没有遗留编译/测试进程。
- 独立 check 补强的真正 save 失败与迁移 save 失败测试已 7/7 通过。
- 项目实际 formatter 为 oxfmt，改动 JS 已运行；改动 Rust 已定向 rustfmt。全仓 cargo fmt --check 发现既有 company_spec 格式偏差，未改无关代码。
- 仓库未发现 ESLint 配置；未调用 LSP。git diff --check 通过。

## 限制

未构建/替换安装客户端，未使用用户真实 WitOps 账号做 UI 登录；真实宿主 E2E 用虚拟凭据验证密码保存和恢复，不声称验证外部平台登录。
未执行全仓测试/发布/提交。已有 .gitignore、.trellis/.kit-version 及主会话 spec 修改未覆盖。丢失的旧密码无法恢复，需要重新输入。
