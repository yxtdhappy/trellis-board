# 桌面插件凭据持久化

## 1. 范围与触发

适用于桌面宿主启停、插件 secrets RPC、凭据配置引用与旧文件迁移。统一账号/WitOps 等消费者复用同一个宿主存储，不各自实现密码文件。修复背景：旧版把插件新保存的密码写进会在宿主生命周期被删除的 secrets.json，导致重启丢失。

## 2. 接口

- 插件保持 ctx.secrets.get/set/delete 与现有命名空间权限。
- createPluginRuntime / PluginSupervisor 可选 secretsStore，提供 snapshot、set、delete；未注入时沿用既有文件后端。
- 配置解析接收 secretRefs，secret 引用解析和动态读取使用同源凭据。
- Node createDesktopSecrets 与 Rust plugin_host::secrets 通过父子进程 stdin/stdout 通信；不会新增浏览器可调用的解密命令。

## 3. 数据与生命周期契约

- 持久文件位于当前 serverHash/userId scope 的 secrets.dpapi，使用 Windows DPAPI CurrentUser；文件替换复用 ConfigStore 原子写。
- 内部请求带 event=secrets、id、operation=load/save；保存携带 document 和最近读取的 expected 快照。回包 event=secrets-result 对应相同 id，结果与错误互斥。通道消息不得写入日志。
- ready 前开始服务凭据请求，避免插件启动取密码与宿主等待 ready 相互等待。
- 新文档使用 version=1、encoding=plain、refs；plain 仅描述 DPAPI 内部值，磁盘外层始终为密文。旧文档没有 encoding 时兼容解开 AES 包装。
- Rust 在写锁内校验当前文档与 expected 一致，拒绝迟到快照覆盖。保存和删除串行执行，原子落盘成功后才确认；停止、重载、切号不删除持久文件。切号不复用旧进程的 scope。
- 旧 secrets.json 只作为迁移输入，持久文件存在时不得覆盖它；迁移成功后再清理。旧加密值与新原始密码必须可区分，不根据新密码字符串前缀猜测格式。
- 已丢失且无备份的密码无法恢复，需要重新填写。

## 4. 校验与错误矩阵

| 条件 | 要求 |
| --- | --- |
| key 越权或格式非法 | 宿主拒绝，不访问其他插件凭据 |
| 持久文件不存在 | 读取旧副本迁移或初始化空库 |
| 持久文件损坏或解密失败 | 明确错误，保留文件，禁止当作空库覆盖 |
| 原子写失败 | 不返回保存成功，旧文件保持可读 |
| 管道关闭或请求超时 | 返回失败，防止不确定状态的后续写覆盖 |
| 多插件同时保存 | 串行读改写，不丢失任何已确认的值 |
| 主动删除后出现遗留副本 | 不复活已删除的密码 |

## 5. 正常、边界与异常场景

正常：保存统一账号密码后完整重启，WitOps 仍可解析凭据并按既有机制重新登录。
边界：空库首次启动、ready 前读取、修改密码、清除最后一个密码、合法密码包含旧格式前缀。
异常：解密失败、写入失败、迁移失败、管道断开、超时；不得输出密码或破坏原数据。

## 6. 必需测试

- Node 存储适配覆盖连续实例恢复、修改/清除、并发不同 key、迁移、失败保留和格式前缀。
- Supervisor 配置引用与动态读取共源，Team 模式的 secrets 拒绝策略不变。
- Windows Rust 覆盖真实 DPAPI 保存/读取、原子替换、隔离及 ready 前消息。
- 隔离真实宿主 API 保存→重启→读取，结合响应、日志及持久结果。
- 完整客户端重启 UI 验收独立记录，不能用 DPAPI 往返单测替代。

## 7. 禁止与正确做法

禁止：向临时 secrets.json 写入后返回成功，退出时无条件删除；或者只在正常退出时备份密码。
正确：每次变更完成 DPAPI 原子持久化后再确认；运行时读持久来源，临时迁移副本仅在迁移成功后删除。
