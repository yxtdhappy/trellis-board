# 插件静态扫描摘要

## 扫描范围

对 `plugins/` 做只读静态扫描，覆盖 `filesystem`、`internal-info`、`secrets`、`jscpd` 四类规则；依赖清单不存在，OSV 扫描未执行。

同时按插件逐个扫描，用于把命中归属到具体插件。

## 结果

`plugins/` 没有仓库级扫描契约，使用通用默认阈值：文件 600 行、函数 100 行。

整目录扫描：103 findings / 101 candidates。

| 维度 | 数量 |
| --- | ---: |
| `jscpd.clone` | 64 |
| `size.file-loc` | 14 |
| `size.function-loc` | 19 |
| `internal-info` | 6 |

单插件扫描合计 74 条；整目录多出的部分主要是跨插件重复，以及整目录才运行的 `internal-info`。

## 主要命中

### 巨型函数

| 文件 | 函数 | 行数 |
| --- | --- | ---: |
| `plugins/witops-workbench/index.js:235` | `onStart` | 1547 |
| `plugins/witops-core/index.js:106` | `onStart` | 1508 |
| `plugins/scenario-copilot/index.js:253` | `onStart` | 1210 |
| `plugins/witops-core/dispatch.js:79` | `createDispatch` | 1132 |
| `plugins/witops-core/create-workitems.js:713` | `createAgentWorkitemApi` | 1066 |
| `plugins/acp-dispatch/index.js:166` | `onStart` | 705 |
| `plugins/jenkins-ops/jenkins-client.js:312` | `createJenkinsClient` | 567 |
| `plugins/jenkins-ops/index.js:171` | `onStart` | 457 |
| `plugins/accounts-core/index.js:110` | `onStart` | 326 |

### 巨型文件

| 文件 | 行数 |
| --- | ---: |
| `plugins/witops-workbench/index.js` | 1782 |
| `plugins/witops-core/create-workitems.js` | 1778 |
| `plugins/witops-core/index.js` | 1614 |
| `plugins/witops-workbench/panel/app.js` | 1537 |
| `plugins/scenario-copilot/index.js` | 1462 |
| `plugins/witops-core/dispatch.js` | 1210 |
| `plugins/witops-core/panel/team.js` | 1140 |
| `plugins/witops-core/panel/app.js` | 1062 |
| `plugins/jenkins-ops/jenkins-client.js` | 878 |
| `plugins/acp-dispatch/index.js` | 871 |

### 重复代码

生产代码重复 38 条，测试重复 26 条；跨插件重复 24 条。

典型：

- 各插件 `test/manifest.test.js` 的清单校验样板。
- `accounts-core` / `jenkins-ops` 的面板静态资源读取与路由。
- `witops-core` / `witops-workbench` 的面板资源服务与面板 CSS。
- `accounts-core/index.js:412` ↔ `jenkins-ops/index.js:309`。
- `witops-core/index.js:1065` ↔ `witops-workbench/index.js:286`。
- `acp-dispatch/index.js:408` ↔ `:576`，以及 `:441` ↔ `:605`，两条派发路径高度重复。
- `witops-core/create-workitems.js:606/629/652` 三次构造同类错误响应。

### internal-info

6 条命中已脱敏，只保留 locator。人工核对后：

- 1 条是真实注释中的设计文档章节引用，建议清理。
- 2 条是 HTML `<section>` 标签被误判为文档章节引用。
- 3 条是测试夹具中的 `.local` 域名被识别为内部服务地址。

结论：该规则需要区分 HTML 结构与测试夹具，不能直接把 6 条都当真实风险。

## 配套检查

```bash
yarn test --scope=plugins
```

结果：186 tests，185 pass，1 skip，0 fail。跳过的是 `plugins/acp-dispatch/test/real.test.js`，需要 `TRELLIS_REAL_ACP=1` 和真实 ACP agent。

```bash
node_modules/.bin/oxlint plugins
```

结果：25 warnings，0 errors。主要包括未使用变量、重复对象键、控制字符正则和不必要的 spread。

## 结论

扫描证据支持以下重构方向：

1. 先拆 `onStart` 与 `panel/app.js`，而不是先换框架。
2. 跨插件重复优先抽测试脚手架和面板公共层。
3. `witops-workbench` 是最高风险点：30 条路由、1537 行面板、0 测试。
4. 拆分前必须先补测试；否则无法证明行为不变。
