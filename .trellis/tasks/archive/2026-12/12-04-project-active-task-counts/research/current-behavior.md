# 项目计数现状与约束

## 已查证的实现

- `packages/web/src/features/board/selectors.ts:7` 的 activeTasks 只检查 `!task.archived`；`packages/web/src/pages/board/BoardPage.tsx:243` 也按此统计进行中，status=in_progress 并非现有产品口径。
- `packages/web/src/hooks/useBoard.ts:115` 每页查询 limit=100，并把搜索、项目、taskSpace、scope、负责人等 filters 传给 `/api/tasks/query`。不能使用当前页 tasks.length 计算侧栏项目总量。
- `packages/web/src/hooks/useBoard.ts:522` 附近从 `/api/team/status` 的 projects 与 associationProjects 合并项目，按 id 去重并做团队展示筛选。
- `packages/web/src/components/layout/project-rail/ProjectEntry.tsx:121` 项目导航行已有项目名、桌面关联状态、待归属提示和操作按钮；尚无项目进行中计数。相关 Project 类型在 `project-rail/types.ts:3`。
- `packages/server/team/gitless-board-service.js:133` 的 status 目前只有项目装饰、待归属汇总及 Agent 状态，没有权威项目任务计数。
- `packages/server/team/task-space/access.js:145` 的 listReadable 默认排除停用及已退役任务空间；listStatusReadable 在约 392 行使用 includeDisabled=true，给侧栏保留停用分支信息。因此不能直接汇总 status 返回的所有分支。
- `packages/server/team/task-space/view.js:52` 每分支已有 activeTaskCount。`packages/server/team/task-space/shared.js:436` 按 archived=0 汇总原始索引，没有应用看板的基线覆盖规则。
- `packages/server/team/task-index/query.js:65` 附近存在基线覆盖排除条件：基线空间存在相同稳定任务身份时，非基线副本不进入查询。只相加各分支 activeTaskCount 会与看板产生差异，不能据此声称准确。
- `packages/server/team/task-index/query.js:270` 附近 resolveQueryScope 通过 listReadable 做授权项目/任务空间收敛；聚合应复用这类授权边界与查询语义。
- `packages/server/test/team-task-index-v10.test.js:1263` 已覆盖多项目、多分支、基线副本、权限、分页隔离，可作为计数测试夹具参考。
- `packages/web/src/hooks/useBoard.ts:224` 的 alignBoard 同时重载任务与 Team 状态；SSE、focus、重连已驱动刷新，另有可见页面 10 秒兜底。
- `packages/server/team/http/common.js:236` 的 statusEtag 已覆盖 projects 和 associationProjects，新增项目计数应进入现有 ETag，无须新事件。

## 执行边界

- 新统计是服务端已同步且已索引任务的项目总数；未上传的本地任务和 ownership inbox 不进入正常任务列表，不能另行加数。
- 父任务和子任务沿用查询记录口径各计一次，不按 UI 分组卡片计数。功能分支之间独立身份不新增去重政策；只沿用现有基线覆盖规则。
- 新服务端可输出明确 0；旧服务端缺少字段或字段非法时应显示未知，不用当前页、原始分支统计或 taskCount 猜测。
- 客户端和浏览器共用 ProjectEntry；无须新增 Rust/Tauri 命令。
- spec registry 的 packages 输出未列出 legacy `.trellis/spec/frontend` 与 `.trellis/spec/backend`，这两处仍有适用规范。部分 guides 含 public/ 和 standalone 旧路径，实际边界以当前代码和 frontend/backend 规范为准。
- 当前 web package 有 lint、TypeScript 和 Vite build，不能照搬旧 guides 中“没有构建/类型检查”的描述。

## 任务分类

complex / fullstack：涉及服务端聚合契约、前端类型和展示，且必须验证权限、基线覆盖和分页独立性，因此需要 design.md、implement.md。此时只规划，未获实施批准。


## 2026-12-04 用户补充与截图取证

- 用户明确要求：侧栏尽量精简；零任务不显示计数；项目展开后的分支也显示对应数字；长分支名需要完整查看，并处理数字和现有图标按钮的空间关系。
- 参考截图保存在 `research/reference-project-rail.png`。当前长分支标签省略，而悬停原生 title 只展示一长行状态，不提供完整分支名。
- 根因锚点：`ProjectEntry.tsx:302` 的 branchTitle 不包含 branchName；`:336` 使用 `branchTitle || taskSpace.branchName`，只要存在状态就丢掉名称。`:347` 名称使用 truncate；`:386-444` 的上传/监听/解绑图标与整块名称及状态横向抢宽。
- 项目行也存在同类布局约束：`ProjectEntry.tsx:121-205` 的名称/状态与规范、关联、Agent 按钮共用一行宽度；不能在原布局上简单追加“进行中 N”。
- 拟采用名称与数字在首行、状态与图标在次行的布局；复用现有状态行高度，不加常驻统计文字。长名称省略时用可键盘触发且可折行的完整名称 Tooltip，首行优先呈现名称，状态作为次要内容。
- `components/ui/badge.tsx` 已提供 Badge size=xs 和 shrink-0，组件规范将通用计数归到 Badge；无需新造徽标原语。`components/ui/tooltip.tsx` 的 Portal 可避免被侧栏 overflow 裁剪。
- `project-rail/association.ts:387` 的 visibleTaskSpaces 只控制本机 worktree 可见性；项目总数仍覆盖所有参与默认看板查询的可读分支，不能被本机隐藏状态缩小。
- 分支现有 activeTaskCount 是管理统计原始值。本次增加侧栏一致口径的 `boardActiveTaskCount`，不能改变旧字段含义或在新字段缺失时回退原始值。
- 最新 workflow 要求本次接口扩展在提交前安排一轮本机 API E2E，并写 api-e2e-report.md。已检索项目 .agents/skills、用户 .agents/skills 与 .codex/skills，未找到独立 trellis-api-e2e 技能；执行阶段需再次定位，必要时按 workflow 明文契约和 trellis-board-e2e 的隔离方式完成请求/日志/响应/数据库证据，不把本次接口改动标为不适用。


## 2026-12-04 显示开关与偏好保存

- 用户追加：提供是否展示统计数字徽标的开关。拟放入已有“偏好设置”，默认开启，一个开关控制全部项目和分支，避免增加侧栏常驻控件；该位置/默认值作为最新评审方案的一部分。
- `packages/web/src/features/settings/PreferencesDialog.tsx:70` 使用 useAppearance，已有主题、字体、通知与“恢复默认”；`components/layout/TopBar.tsx:330` 的头像菜单已有入口。
- `packages/web/src/app/theme.tsx:20` AppearanceContextValue 是现有偏好唯一状态源，`:99` 调 appearance_load，`:150` 调 appearance_save。touched guard 防止异步读取覆盖用户刚做的选择，并防止挂载默认值直接覆盖设备文件。
- `packages/web/src/lib/appearance.js` 与 appearance.d.ts 提供默认值/归一化/存储 key，`packages/web/test/appearance.test.js` 是现有行为测试位置；新增布尔偏好可沿用这些入口。
- 桌面偏好是设备级 appearance.json，不只是某个 origin 的 localStorage。`packages/desktop/src-tauri/src/appearance.rs:15` 的 Appearance、`:59` 的 load 与 `:70` 的原子 save 需要补充字段；`main.rs:391` 的 appearance_save 已有缺省 notifyMode 保留既有值的兼容先例。
- headless 浏览器客户端也走本机桥：`packages/web/src/desktop/tauri.ts:14`。桥端在 `packages/desktop/src-tauri/src/bridge.rs:242` 分派 appearance_load/save，`:917` 附近另有自己的偏好结构和持久化，必须同步字段以保持客户端行为一致。
- 新偏好建议为 showTaskCountBadges:boolean，默认 true；浏览器本地存储只接受明确 true/false 字符串，不能用 Boolean('false')。旧文件缺字段取默认，旧 Web 保存未传字段时保留已有值，旧 native 返回缺字段时保留前端本地回退选择。
- 范围因此补充现有桌面/本机桥偏好读写的可选字段，仍不新增命令、不改授权或数据库。新增持久化仅为用户自己的显示偏好。
