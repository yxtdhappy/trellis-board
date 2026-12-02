# 看板展示任务根目录全部 Markdown 产物

## Goal

让任务详情稳定展示任务根目录中的全部 Markdown 文档，并兼容后端任务使用的
`api-e2e-report.md` 作为 E2E 完成证据。这样任务产物不再受少量硬编码文件名限制，
看板也能直接读取 `mdp-backend-service` 当前生成的 API E2E 报告。

## Background

- `mdp-backend-service` 的后端任务规范要求把真实接口验证写入任务根目录
  `api-e2e-report.md`。
- 看板服务端当前只读取固定文件 `e2e-report.md`，并把结果放入唯一的
  `artifacts.e2eReport` 字段。
- 看板前端再按固定 key 列表渲染任务产物，因此未预定义的根目录 Markdown 文件不会出现在界面。
- 本次修复需要同时覆盖本地扫描、Team 物化任务的详情读取、前端展示和扫描缓存失效。

## Requirements

### R1 根目录 Markdown 全量展示

- 任务详情应展示任务根目录中所有直接存在的普通 `.md` 文件。
- 不递归扫描 `research/`、`evidence/` 等子目录。
- 已拥有语义卡片的内置产物（`task.md`、`prd.md`、`design.md`、`implement.md`、
  `implementation-report.md`、`check-report.md`、`e2e-report.md`）继续使用现有标签、提示和顺序。
- 其他根目录 Markdown 文件排在语义卡片之后，以文件名为主要标识展示。
- 同一路径只能生成一个产物卡片，不允许内置卡片与通用卡片重复。

### R2 兼容 API E2E 报告

- 当任务根目录存在 `api-e2e-report.md` 且不存在 `e2e-report.md` 时，
  `api-e2e-report.md` 应作为 `e2eReport` 的兼容来源，使“真实验证”阶段可依据其内容完成推导。
- 报告卡片的路径必须指向实际存在的 `api-e2e-report.md`，内容按现有 Markdown 查看器展示。
- 当两个报告同时存在时，`e2e-report.md` 保持兼容来源优先；`api-e2e-report.md`
  仍须作为根目录 Markdown 文档单独展示。

### R3 数据与缓存一致性

- 任务详情返回新增的根目录 Markdown 列表；看板列表接口不得携带产物正文。
- 新增、修改或删除根目录 Markdown 文件必须使相关任务扫描缓存失效。
- 单个 Markdown 内容继续沿用现有详情读取上限，避免详情响应无界膨胀。
- Team 模式下物化后的任务目录必须走同一套扫描规则，不新增 Team 专用解释逻辑。

### R4 向后兼容

- 现有固定产物字段保持不变。
- 新增字段只能做增量返回，旧前端忽略该字段时仍能正常工作。
- 文件读取失败或任务目录中没有 Markdown 文件时，不阻塞任务详情加载。

## Acceptance Criteria

- [ ] 任务根目录新增一个未预定义的 `notes.md` 后，刷新任务详情可在“任务产物”中看到并打开该文件。
- [ ] 上述 `notes.md` 出现在语义卡片之后；`prd.md`、`check-report.md` 等内置文件不会重复出现。
- [ ] `research/nested.md` 等子目录 Markdown 不进入根目录产物列表。
- [ ] 仅存在 `api-e2e-report.md` 时，“E2E 报告”卡片可打开该文件；当内容包含明确的 E2E 通过证据时，
  “真实验证”阶段推导为已完成。
- [ ] `e2e-report.md` 与 `api-e2e-report.md` 同时存在时，两张文档都能通过界面访问，且没有路径重复卡片。
- [ ] 在服务运行期间新增、修改或删除根目录 Markdown 后，无需重启即可在后续详情请求中看到最新内容。
- [ ] `/api/board` 列表响应仍不包含 `artifacts` 正文。
- [ ] 自动化测试覆盖服务端扫描与缓存、API E2E 兼容、前端合并去重和排序。

## Out of Scope

- 不展示子目录中的 Markdown 文件树。
- 不支持 `.mdx`、图片、JSON、日志或其他文件类型的产物预览。
- 不新增 Markdown 编辑器、上传、删除或在线修改能力。
- 不改变 Trellis 任务目录规范或 `mdp-backend-service` 的 API E2E 报告文件名。

## Key Decisions

- 统一通过扫描器返回根目录 Markdown 集合，前端只负责合并固定语义卡片并去重。
- `api-e2e-report.md` 是 `e2e-report.md` 的兼容后备，不替换现有文件名。
- 产物正文继续只存在于任务详情投影中，不进入列表投影和持久化看板缓存。
