# scenario-copilot 拆分设计

## 目标结构

```text
plugins/scenario-copilot/
  index.js
  server/
    config.js
    state.js
    services/scenario/{process,runs,outlines,regressions}.js
    routes/{runs,outlines,regressions}.js
    capabilities/index.js
  panel/
    index.html
    app.js
    app.css
    core/{store,bridge-api,dom,format}.js
    views/{tasks,runs,detail}.js
    dialogs/outline.js
  test/（保留 outline-flow/manifest，补 service 与资源测试）
```

## 后端边界

- `process.js`：spawn、env、cwd、超时、取消、日志、退出码。
- `runs.js`：运行记录、持久化、恢复、状态归一化、历史。
- `outlines.js`：生成/保存/解析/关联。
- `regressions.js`：预检/启动/取消/汇总。
- routes：`/defaults`、`/tasks`、`/history`、`/runs*`、`/run`、`/cancel`、`/outlines*`、`/regressions*`。
- 保留 19 条路由与原顺序；service 不直接访问 `ctx.http`。

## 面板边界

- `store.js`：任务、大纲、运行、回归、日志、选中项。
- `bridge-api.js`：所有 bridge 调用。
- `views/tasks.js`、`runs.js`、`detail.js`：任务/运行/详情。
- `dialogs/outline.js`：大纲弹窗。
- `app.js`：初始化、导航、轮询、全局事件。

## 兼容性

- `MOM_*` 环境变量、场景根目录探测、输出目录、storageState、子进程命令不变。
- 19 条路由、16 个 capability 方法、日志/错误码不变。
- 经典脚本命名空间 `window.Scenario`；`panelAssets` 白名单。

## 风险

- 子进程与取消是高风险；先补 fake 进程/临时目录测试，再搬运实现。
- 重启后 running 记录收尾为中断的行为必须保留。
