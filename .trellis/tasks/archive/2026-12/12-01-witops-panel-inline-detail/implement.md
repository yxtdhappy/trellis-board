# 实施计划：witops-core 面板内联渲染工作项详情

## 前置检查

- [ ] `git -C /opt/app/work/github/trellis-board/plugins status --short` 记录嵌套仓库里**他人**的未提交改动，
      实施时不 `git add` 这些文件；提交只进主仓库 `trellis-board`。
- [ ] 确认 `plugins/witops-core` 在 4517 宿主的实际运行路径（`readlink -f`），避免改到非运行副本。
- [ ] 读 `.trellis/spec/backend/plugin-runtime.md` §7.1/§7.2 与 `.trellis/spec/backend/plugin-testing.md` L3 约定。

## 步骤

1. **抽公共详情函数** — 新增 `plugins/witops-core/detail.js`：
   - `fetchDetail({ session, client, type, id })`：`nodeTaskDetail` → `story`/`detail` 回退，错误吞规则与
     `dispatch.js:474-505` 完全一致；
   - `normalizeDetail(type, detail)`：编号/标题/状态/优先级/负责人/截止/模块/迭代/类型/父级/描述/附件/链接；
   - 改 `dispatch.js` 调用新函数（不改行为），跑 `node --test plugins/witops-core/test/index.test.js` 确认无回归。

2. **新增面板路由** — `plugins/witops-core/index.js`（放在 `:1274` `/mine` 附近）：
   - `GET /item-detail`：校验 `type ∈ {0,2,3,4}`、`id` 非空；
   - `session.authorized` 拉详情 → `normalizeDetail` → 需求附 `childTask`、按需附 `workHours`；
   - 错误映射 400/403/404/502，沿用 `respond`/`failure`。

3. **消毒器** — 新增 `plugins/witops-core/panel/sanitize-html.js`：
   - 白名单/属性/URL 策略按 `design.md` §4；
   - 导出 `sanitizeToFragment(html, doc)`；解析失败或空结果由调用方回退 `textContent`；
   - 纯函数 `shouldKeepTag/shouldKeepAttr/safeUrl` 单独导出以便在 Node 下单测。
   - 验证：`node --test plugins/witops-core/test/sanitize-html.test.js`。

4. **弹窗渲染模块** — 新增 `plugins/witops-core/panel/detail.js`：
   - `openItemDetail(type, id, { force })`：`bridge.get('/item-detail?...')` → 渲染；含 loading/error/retry；
   - 30s 缓存 `Map`；渲染函数 `renderMeta/renderDescription/renderChildren/renderAttachments/renderWorklog`；
   - 只构造 DOM 节点，不拼 HTML 字符串。

5. **面板接线** — `panel/index.html` 加 `<dialog id="detail-dialog">` 与 `<script src="…/panel/detail.js">`；
   `panel/app.js`：`storyCell()` 拦截点击（保留修饰键/中键的原生外跳）、编号与标题可点、操作列加「查看」。

6. **样式** — `panel/app.css` 加 `#detail-dialog` 宽度/滚动/表格/代码块样式，颜色只用 `--tb-*` 令牌。

7. **测试** —
   - `plugins/witops-core/test/detail-routes.test.js`：成功、需求子任务、403、400、回退；
   - `plugins/witops-core/test/sanitize-html.test.js`：剥离与保留矩阵；
   - 复用 `test/fixtures/witops-fixture.js:290` 的 `nodeTask/detail` fixture，必要时补字段。

8. **文档** — `plugins/witops-core/README.md` 补「面板内联详情」小节；`.trellis/spec/backend/plugin-runtime.md`
   若新增通用约定（面板只读详情 + 消毒渲染）再补一段，否则不写重复内容。

## 验证命令

```bash
node --test plugins/witops-core/test/*.test.js          # 插件 L3
node scripts/test.mjs --scope=plugins                   # 插件范围（含真实子进程 harness）
node --test packages/server/test/*.test.js              # 确认 detail.js 抽取未影响 server 侧
npx oxfmt --check plugins/witops-core                   # 格式
```

手工验收（4403，`http://127.0.0.1:4403`，需已登录面板）：

- 点「需求」列 → 弹窗出编号/标题/状态/负责人/描述（含表格、代码块），无外跳；
- `Ctrl` 点击同一格 → 新标签页打开 WitOps；
- 点「缺陷」「任务」行的编号 → 对应详情；
- 断网或改错 `baseUrl` → 弹窗显示错误 + 重试可恢复；
- 关闭再打开同一行 → 30s 内不重复请求（网络面板确认）。

## 完成门禁

- [ ] `node scripts/test.mjs --scope=plugins` 全绿；
- [ ] `npx oxfmt --check` 干净；
- [ ] 4403 手工验收项逐条勾选并记录在 `check-report.md`；
- [ ] 主要改动文件行数在 `.trellis/spec/guides/module-size-guide.md` 精神内（新逻辑进新模块，`index.js` 只接线）。

## 回滚点

1. 步骤 1（`detail.js` 抽取）独立可回滚：`dispatch.js` 改回内联实现。
2. 步骤 2-6 可整体回滚：删路由与 `panel/detail.js`、`sanitize-html.js`，`storyCell()` 恢复纯外链。
3. 提交粒度按「抽取 / 后端路由 / 前端弹窗」三段，便于单独 revert。
