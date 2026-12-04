# 项目与分支任务计数

## 1. Scope / Trigger

修改 ProjectRail/ProjectEntry、Team status 数量或显示偏好时适用。计数是默认看板查询范围中的未归档任务总量。

## 2. Signatures

- `taskSpaceIndex.activeTaskCounts(actor) -> { projects: Map<projectId, number>, taskSpaces: Map<taskSpaceId, number> }`。
- `GET /api/team/status` 的 projects 与 associationProjects：项目 `activeTaskCount`，每个 taskSpace 的 `boardActiveTaskCount`。
- `appearance_load` 返回可选兼容字段 `showTaskCountBadges: boolean`；`appearance_save({ theme, fontSize, notifyMode?, showTaskCountBadges? })` 保留未提交的设备徽标偏好。
- 前端 `useAppearance().showTaskCountBadges/setShowTaskCountBadges`，localStorage key `trellis-show-task-count-badges`。

## 3. Contracts

- 聚合沿用 `resolveQueryScope` 的默认可读空间集合与 `withoutBaselineDuplicateSql()`；排除归档、停用和退役空间，保留既有基线副本抑制规则。父子任务各按一条记录计数。
- 批量按 project/taskSpace 分组；不按 task page 长度统计，不把原始分支 `activeTaskCount` 当作看板计数。原字段继续供管理统计使用。
- 主区搜索、负责人、scope、分支等筛选不影响侧栏总数；项目不因本机隐藏 worktree 行而少计。
- statusEtag 覆盖数量；复用现有 SSE 对齐、手动刷新、重连和 10 秒可见兜底，不新增请求循环。
- 默认开启，零不渲染徽标，正数完整显示；未知为 `—`。关闭时两层数字及未知标记全部移除且不占位，恢复默认重新开启。
- 名称与计数首行、状态与图标次行；ProjectNameButton 的 Tooltip 首先给出完整名称，支持键盘、折行和视口避让。原有操作使用独立按钮，不嵌套在导航按钮中。
- 浏览器按 origin 保存，桌面使用设备 appearance.json，本机桥使用 Agent root/appearance.json。两种 Rust 实现同步字段；旧文件缺字段默认 true，非法新字段不得损坏原有主题/字号/通知。
- 旧 Web 保存省略字段保留设备既有值；旧 native/bridge 未返回字段时保留前端同源回退值。挂载不自动写默认值，touched guard 防止迟到加载覆盖用户选择；存储失败退化为会话内可用。

## 4. Validation / Error Matrix

| 输入/条件 | 输出 |
| --- | --- |
| 0，显示开启 | 条目保留，徽标隐藏 |
| 正安全整数，显示开启 | 准确纯数字徽标 |
| 缺失、null、负数、小数、非有限、超安全整数 | `—`，说明暂不可用 |
| 显示关闭 | 无统计徽标/占位，完整名称与操作仍可用 |
| 无权限项目 | 不提供项目与计数 |
| 旧设备文件缺 showTaskCountBadges | true |
| 旧 Web save 未传新字段 | 保留已存 bool |
| 旧 native load 未返回新字段 | 保留浏览器本地回退 |

## 5. Good / Base / Bad Cases

- Good：项目 108 个任务，首屏只取 100 条，侧栏仍显示 108；分支 3 归档后徽标消失，项目变为 105。
- Base：两个空分支的导航仍存在，不显示 0；偏好关闭后所有计数消失。
- Bad：直接相加管理端分支原始值导致基线副本重复；用 `branchTitle || branchName` 让长分支名在有状态时无法完整查看。

## 6. Tests Required

- server team-task-index-v10：多项目分支/基线副本、超过 100、归档/删除、停用/退役与权限。
- team-gitless-http：status 项目/分支字段与查询总数对齐，两份项目数组一致。
- web project-task-counts：零/正数/非法/未知/关闭、持久化 false 不被字符串真值误判。
- Rust appearance：旧配置、非法字段保留其它偏好与 false round-trip；真实 native/bridge 省略字段保存和进程重启读回。
- UI：四位数与所有适用图标同时出现，14/16/18/20px，浅深主题，390px 移动抽屉，hover/Tab 完整名称，操作不误触导航。

## 7. Wrong vs Correct

- Wrong：`projects[id].count = tasks.filter(t => t.projectId === id).length`。
- Correct：使用 Team status 中已授权且应用查询规则的项目/分支汇总，当前页仅服务于主任务区域。
- Wrong：`Boolean(localStorage.getItem(key))` 会把字符串 `false` 读成 true。
- Correct：`normalizeShowTaskCountBadges` 识别 bool false/字符串 false，其余缺省为 true。
