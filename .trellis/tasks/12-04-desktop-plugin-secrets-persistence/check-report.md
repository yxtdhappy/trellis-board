---
mode: independent
agent: trellis-check
session: codex_01a23f43-50ef-7e33-9365-e14e05af11cb
base: 73b3476a8d0a2319055a8b0319e1fde1384821f0
scope: .trellis/spec/backend/plugin-runtime.md,.trellis/spec/desktop/tauri-commands/index.md,.trellis/spec/desktop/tauri-commands/plugin-secrets-persistence.md,packages/desktop/plugin-host/host.mjs,packages/desktop/plugin-host/secrets.js,packages/desktop/src-tauri/build.rs,packages/desktop/src-tauri/src/plugin_host.rs,packages/desktop/src-tauri/src/plugin_host/tests.rs,packages/desktop/src-tauri/src/plugin_host/secrets.rs,packages/desktop/src-tauri/src/plugin_host/secrets_e2e.rs,packages/desktop/test/secrets.test.js,packages/server/plugins/config.js,packages/server/plugins/runtime.js,packages/server/plugins/supervisor.js,plugins/accounts-core/server/services/accounts.js
diff: sha256:b79b86275cae707960de6d0501a64ff65ab1846114173031f00b3ad865beec1d
---
# 独立检查报告

## 结论

代码检查通过，未发现尚未修复的阻塞性代码问题。完成共享存储、权限、配置引用、生命周期、旧格式迁移和失败保留审查。完整 Windows 客户端 UI 与安装包升级仍未验证，不以宿主 API E2E 代替。

## Findings（已修复）

- packages/desktop/src-tauri/src/plugin_host/secrets.rs：解密结果为合法 JSON null 时与文件不存在混淆，可能导致空库初始化覆盖原文件。检查代理发现并与实现代理协调修复，load/save 共用 schema 校验；回归断言读取和写入均失败，原文件字节保留。
- packages/desktop/test/secrets.test.js：原失败测试在 load 阶段就失败，不能证明 save 失败保留数据。检查代理增加 failOperation，使普通保存和迁移均实际在 save 阶段失败，并断言调用顺序与旧值保留。
- packages/desktop/src-tauri/src/plugin_host/secrets_e2e.rs：检查代理增加修改密码后完整宿主重启读取最新值，保留原先保存、日志、DPAPI、清除后重启不复活验证。
- packages/desktop/src-tauri/src/plugin_host/tests.rs：检查代理补充 secrets.js 嵌入资产断言，防源码测试通过而发布资源缺失。

## Findings（未修复）

无未修复的本任务范围内阻塞性代码发现。

验收边界：未构建和替换用户安装的完整客户端，未执行真实 WitOps 账号登录、外部会话过期重新登录及客户端 UI 操作。这些需新版客户端现场验收；隔离宿主测试只证明本地共享凭据跨进程重启保存与恢复。

## 关键契约复核

- Supervisor 保留 secrets 命名空间与 Team 模式拒绝策略，动态读取和配置 secret 引用使用同一 snapshot。
- Rust 固定 scope 内 DPAPI CurrentUser 加密，复用原子写，成功落盘后确认；无前端解密入口，无日志输出密码。
- Node 串行读改写，Rust 写锁内 expected 比较防迟到快照覆盖；通道超时后拒绝继续写。
- ready 前持续处理父子管道请求；启停/重载不再删除持久文件。
- 旧文件迁移成功才清理；持久副本优先，主动删除不复活。encoding=plain 区分 DPAPI 内原始密码与旧 AES 包装，合法 enc:v1 前缀密码保持原值。
- 账号列表与凭据解析读取失败明确报错，不把存储故障显示成密码未配置。
- Node 覆盖独立用户存储；Rust 既有 scope key 测试覆盖服务器/用户目录区分。新增真实 E2E 覆盖保存、修改、重启读取和清除后重启。

## 验证

- 格式/Lint：检查代理运行 oxfmt --check，7 个改动 JS 文件通过；定向 Rust rustfmt --check 通过；git diff --check 通过。仓库无 ESLint 配置，未虚报 ESLint 通过。项目实际 formatter 为 oxfmt。
- TypeCheck：最终 Windows cargo test 编译通过，覆盖改动 Rust 类型检查。JS 无独立类型检查配置，未运行 LSP。
- 检查代理独立执行 Node 新增 secrets 测试：7/7 通过。
- 检查代理独立执行 server plugin-secrets、accounts-core、WitOps accounts-integration：19 通过，1 Windows 文件权限用例跳过。
- 实现代理最终执行 cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml plugin_host：12/12 通过，包含 null schema 修复、真实 Windows DPAPI、覆盖密码后宿主重启及新资源断言；最终编译 1m32s，测试 9.49s。
- 实现代理已执行桌面 host 既有测试 4/4；结果见 implementation-report.md。
- API E2E：真实 Rust 私有管道 + Node 宿主 + accounts-core HTTP + Windows DPAPI，使用项目内虚拟账号数据，保存后日志及密文核验、修改后重启、清除后再次重启全部通过，见 api-e2e-report.md。
- 未运行全仓测试、完整打包与 UI 验收；未提交、暂存、发布或操作用户真实凭据。已知全仓 cargo fmt 基线差异位于无关 company_spec，未扩大修改范围。