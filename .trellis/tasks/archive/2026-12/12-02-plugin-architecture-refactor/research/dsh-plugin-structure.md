# DeepSeek Harness 插件目录调研

## 调研对象

- DeepSeek Harness 官方插件打包文档：https://github.com/deepseek-ai/deepseek-harness/blob/HEAD/docs/user/develop/basic/publish.md
- DSH 插件模板：https://github.com/kun2-5code/dsh-plugin-template
- DSH Plugin Anatomy：https://deepseekdocs.com/en/docs/learn/core/plugin-anatomy

## 标准形态

DSH 的完整插件模板大致为：

```text
my-plugin/
├── package.json
├── cordis.patch.yml
├── tsconfig.json
├── tsconfig.client.json
├── tsdown.config.ts
├── src/
│   ├── index.ts
│   ├── commands.ts
│   ├── service.ts
│   ├── hook.ts
│   └── client/
│       ├── index.ts
│       ├── config-card.tsx
│       ├── sidebar-action.tsx
│       └── ...
├── lib/
├── assets/
├── tests/
│   ├── host-half.spec.ts
│   └── slot-registration.client.spec.ts
└── README.md
```

## 可借鉴的原则

1. 宿主半边与客户端半边分离：`src/index.ts` 对 `src/client/`。
2. 一个 UI surface 一个模块，不把所有界面塞进一个入口。
3. 入口只做装配：`apply(ctx)` 注册能力、命令、服务、钩子。
4. 测试镜像源码结构：host 测试与 client 测试分开。
5. 静态资源独立：`assets/`、`locale/`、图标。
6. 有明确发布边界：manifest、构建产物、入口。

## 不能照搬的部分

DSH 是 npm 包 + Cordis + TypeScript + 构建产物体系；Trellis Board 插件当前是：

- 固定 `plugin.json` + `index.js` 入口；
- 没有 `package.json`、没有构建步骤；
- 面板是 sandbox iframe 中的经典脚本；
- 面板资源需要登记到 `panelAssets`；
- 桌面端直接把 `plugins/<id>/` 嵌进 EXE。

因此不能引入 `src/` + `lib/` + `tsdown` 的双端构建链，也不能要求插件以 npm 包分发。

## 对 Trellis Board 的映射

| DSH | Trellis Board |
| --- | --- |
| `package.json` + `dsh` manifest | `plugin.json` |
| `src/index.ts` + `apply(ctx)` | `index.js` + `createPlugin({ onStart })` |
| `src/client/` | `panel/` |
| `lib/` 构建产物 | 无构建，直接服务源码 |
| `tests/` host/client | `test/` 镜像 `server/` |
| `assets/`、`locale/` | `assets/`、`panel/` |
| 一个 UI surface 一个模块 | 一个 view/dialog 一个模块 |

## 结论

借 DSH 的分层思想和模块边界，不借它的构建链、框架和分发方式。Trellis Board 的标准目录应以“无构建、经典脚本、面板资源白名单”为前提。
