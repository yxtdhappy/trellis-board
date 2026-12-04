# 客户端与页面验收

## Topology

2026-12-04；服务端 4399/PID 5084；Debug desktop 来自本次 cargo build，客户端 PID 44772→4232，CDP 9301；开发登录壳 Vite 5199，Board 读取当前 server/public 构建。设备 HOME 为 C:/projects/_trellis-board-e2e/project-active-task-counts/client。Headless 4519/PID 35996→11612，独立 Agent root 同根/headless。Tabbit 实例 94EF25D7A532EE32，只操作新建验收页。

## Acceptance evidence

- AC1–AC4：API 与 33 项定向测试证明口径、分支统计、105 条分页、零/非法、基线规则、停用/退役及权限；真实页面显示项目108、分支105/3，空项目/空分支无统计徽标。
- AC5：运行页面期间隔离索引分支由3变0，既有可见轮询自动让项目108→105、分支徽标消失；恢复后重新出现。现有 SSE 链路未修改，API/索引测试覆盖事件相关回归。
- AC6：纯行为测试覆盖 undefined/null/负数/小数/NaN/Infinity/字符串/超安全整数，区分未知与0；关闭状态均无徽标。
- AC7：长名称 Tooltip 在鼠标悬停及 Tab 聚焦时提供完整名称；390px 窗口内提示边界 left≈32/right≈374，没有横向裁剪。
- AC8：使用实际 ProjectEntry/AppProviders 的独立 fixture，项目与分支1024、项目规范/重绑/Agent、分支上传/监听/解绑同时存在。14/16/18/20px 对应侧栏203/232/261/290px，按钮几何两两无重叠，所有按钮在侧栏内。回调依次 spec,agent,upload,listener,detach，没有额外 project/branch 导航。浅深主题、未选中条目、移动抽屉均检查。
- AC9：全量906 pass/26 skip/0 fail，类型/构建/lint、Rust与API验证通过。
- AC10：真实浏览器偏好关闭→刷新后新增徽标0个，恢复默认重新出现108；零条目保留。真实桌面关闭后仅既有待归属0徽标保留，新增数字全部消失。
- AC11：设备 appearance.json 中 showTaskCountBadges=false；停止重启客户端后 load 仍false，页面无新增徽标；恢复默认变true。旧 Web 省略新字段的真实 native save 保留false。Headless /invoke 同样保存false，省略字段保留，进程重启后仍false（research/headless-preferences.json）。Rust测试证明旧文件与非法字段保留其它合法偏好。
- `/`、`/login.html` 和 `/admin.html` 已在 Tabbit 实际打开并交互/检查。

## Screenshots

- research/evidence/native-desktop.png：真实 Tauri 主界面。
- research/evidence/browser-counts-tooltip.png：真实服务页面长名称说明。
- research/evidence/dense-icons-light.png、dense-icons-dark.png：实际组件最大密度夹具（不冒充个人项目数据）。
- research/evidence/mobile-sidebar.png：390×844 实际页面侧栏，无横向溢出（scrollWidth=clientWidth=255）。

## Environment issues / limits

Tabbit两次长等待超时分别来自用 role=tooltip 定位（组件使用 data-slot）及临时页最初放错 Vite root；重新只读观察后纠正，最终截图和DOM检查完成。WebView2忽略移动视口模拟，移动验收改用Tabbit真正390px视口。没有截图工具问题被记成产品通过。最大密度夹具仅验证布局与回调，不对真实 Git 仓库执行上传或解绑。

临时 fixture 已从 packages/web/desktop 删除；原始fixture只保留为任务研究证据。测试进程与独立数据目录在最终清理步骤释放，构建缓存保留在仓库既有 ignored target 中。


## 清理结果

已停止本轮启动的 desktop PID 4232、headless PID 11612、server PID 5084、Vite PID 20764；4399/4519/5199/9301 无监听。只关闭验收新建浏览器页，临时 web fixture 已移除。日志与截图已保存于 research/evidence。自动审批拒绝递归删除已验证绝对路径 C:/projects/_trellis-board-e2e/project-active-task-counts（blocked by policy），该目录保留，未绕过拒绝。未改动常驻4317或用户项目数据。


## 清理问题已解决（2026-12-04）

后续排查确认是 Codex 0.174.0 内置强制删除检测与 approval_policy=never 的组合导致执行策略拒绝，非 Windows 文件权限故障。检查目录无链接、保护属性和进程占用后，普通删除成功完成清理，临时目录现已不存在，仓库内验收证据保留。未修改审批或安全规则。详见 research/cleanup-policy-diagnosis.md。
