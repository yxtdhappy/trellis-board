# 根目录 Markdown 产物 UI E2E 报告

## 结论

PASS。最新前端在隔离 Team 服务中能够展示固定语义产物、`api-e2e-report.md`
兼容 E2E 卡片和未预定义的 `notes.md`，三类文档均可打开并渲染正文。

## 环境

| 项目 | 值 |
| --- | --- |
| 服务端 | `http://127.0.0.1:4399`，PID `38872`，最新工作区源码 |
| 前端 | `http://127.0.0.1:5201`，PID `20220`，Vite 最新源码 |
| 浏览器 | ego-browser TaskSpace `5` |
| 项目 | `mdp-backend-service` / 分支 `dev` |
| 任务 | `.trellis/tasks/12-01-data-service-01-category` |
| HEAD | `b577cb46cc3eb2c8a4d8ae87ce08125cdf20e2c5` |

## 验收结果

| AC | 结果 | 证据 |
| --- | --- | --- |
| 未预定义根目录 `notes.md` 可展示和打开 | PASS | 产物列表存在 `notes`；查看器标题为“工件查看 · notes”，正文正确渲染 |
| 固定卡片在前且不重复 | PASS | PRD、Design、Implement、实施报告、检查报告、E2E 报告各出现一次，之后追加 notes |
| 子目录 Markdown 不混入 | PASS | 页面产物只显示根目录文件；服务端自动化测试覆盖 `research/facts.md` 排除 |
| `api-e2e-report.md` 兼容 E2E | PASS | 卡片名称为“E2E 报告”，路径指向 `api-e2e-report.md`，正文显示真实 API E2E 内容 |
| 真实验证阶段已完成 | PASS | 任务卡片显示“真实验证 · 有证据”；详情阶段来源为“E2E 报告” |
| 双报告/路径去重和排序 | PASS | Web 单元测试覆盖；E2E 列表中固定卡片之后显示通用 notes |
| 缓存更新 | PASS | 服务端测试覆盖新增、修改、删除根目录 Markdown 后重新解析 |

## 视觉证据

- [产物列表](research/e2e-evidence/artifact-list.png)
- [API E2E 报告查看器](research/e2e-evidence/api-e2e-viewer.png)
- [notes 查看器](research/e2e-evidence/notes-viewer.png)

## 操作序列

1. 打开隔离前端 `http://127.0.0.1:5201/` 并登录。
2. 选择 `mdp-backend-service` 的 `dev` 任务空间。
3. 打开任务 `[R35874/R36690] 数据服务分类管理`。
4. 滚动到“任务产物”，确认固定卡片、E2E 报告和 notes。
5. 打开 `api-e2e-report.md`，确认正文为“数据服务分类 API E2E 验收报告”且包含通过证据。
6. 打开 `notes.md`，确认正文为隔离 E2E 测试内容。

## 未覆盖与风险

- 本次是 Web L2 实测，未构建或启动真实 Tauri 客户端；本次修改不涉及桌面 IPC。
- Team 归档 Git 同步因测试使用不可访问示例远端而失败，不影响任务快照详情；归档流程不在本次范围。
- 全仓格式检查仍有 25 个未修改历史文件不符合格式；Web 全量 TypeScript 仍被两个未修改历史文件的非法字符阻断。

## 清理

- 已关闭 ego-browser TaskSpace `5`。
- 已关闭隔离 Team 服务 PID `38872` 和 Vite PID `20220`，确认 4399/5201 端口释放。
- 已删除临时数据库、任务快照和浏览器脚本目录；截图已复制到任务 `research/e2e-evidence/`。
