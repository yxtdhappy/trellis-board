# 添加 Jenkins Windows 客户端构建 Makefile

## Goal

在项目根目录提供面向 Jenkins CI 环境的 `Makefile`，使 Windows 构建节点直接执行 `make` 即可完成依赖安装、Windows 桌面客户端构建与便携打包，并将客户端自动更新所需的完整三件套（`latest.json`、`TrellisBoard_<version>_x64-portable.zip`、`TrellisBoard_<version>_x64-portable.zip.sha256`）校验后干净导出到项目根目录的 `outputs/` 目录。

## Confirmed Facts

- 现有桌面客户端构建链路已由 `scripts/build.mjs`（第 91-138 行）与 `packages/desktop/package-portable.ps1` 提供，依次为 `desktop-ui` → `desktop --skip-ui` → `portable`，参考流水线见 `.github/workflows/windows.yml`（第 154-254 行）和 `docs/client-auto-update.md`（第 64-78 行）。
- 现行客户端自动更新协议仅消费便携 ZIP 产物（不直接分发裸 `.exe`）：
  - `packages/desktop/src-tauri/src/update/manifest.rs`（第 111-122 行）强制要求 `latest.json` 中的 `file` 以 `.zip` 结尾且不含路径分隔符；
  - `packages/desktop/src-tauri/src/update/package.rs`（第 108-159 行）下载 `.zip` 校验 `size` 与 `sha256` 后从中解压唯一的 `trellis-board-client.exe`；
  - `packages/server/team/http/client-updates.js`（第 9-32 行）仅对外放行 `latest.json` 与 `[A-Za-z0-9._-]+\.zip`。
- `packages/desktop/package-portable.ps1`（第 59-61、103-114、199-214 行）固定将产物输出到 `packages/desktop/src-tauri/target/release/bundle/portable/`，包含 `latest.json`、`TrellisBoard_<version>_x64-portable.zip` 与 `TrellisBoard_<version>_x64-portable.zip.sha256`；其受控路径校验不允许直接传入项目根 `outputs/` 作为 `OutputDirectory`，且 PowerShell 5.1 下 `Set-Content -Encoding UTF8` 可能写入 UTF-8 BOM。
- 仓库已签入 `.yarn/releases/yarn-3.5.0.cjs` 并在 `.yarnrc.yml`（第 7 行）声明 `yarnPath`，通过 `node .yarn/releases/yarn-3.5.0.cjs` 即可直接调用锁定版本的 Yarn，无需依赖全局 `yarn` shim 或预先运行 `corepack enable`。
- Windows 节点上的 `make` 实现可能为 GNU Make（MSYS2 / Git Bash / MinGW / Chocolatey）或 BusyBox Make，默认 Shell 在 `cmd.exe` 与 POSIX `sh` 之间差异较大；项目所有自动化脚本均以 Node ESM 编写于 `scripts/`，测试位于 `scripts/test/`（由 `yarn test --scope=scripts` 自动发现）。
- 仓库通过 `.gitattributes`（第 5 行 `* text=auto eol=lf`）与 `.github/workflows/windows.yml`（第 54-62 行）强制所有受跟踪文本文件使用 LF 行尾；根目录 `.oxfmtrc.json` 控制 `yarn format:check` 扫描范围。

## Requirements

- R1（默认 `make` 构建链路）：在仓库根目录新增 `Makefile`，默认目标（直接执行 `make`）按顺序完成：
  1. 安装依赖（`yarn install --immutable`）；
  2. 构建桌面壳前端（`desktop-ui`）；
  3. 构建 Tauri Windows 客户端二进制（`desktop --skip-ui`）；
  4. 打包便携更新包（`portable`）；
  5. 校验便携包产物并导出到项目根目录 `outputs/`。
- R2（`outputs/` 产物范围与洁净导出）：
  - 仅导出客户端自动更新所需的现行三件套：`latest.json`、`TrellisBoard_<version>_x64-portable.zip`、`TrellisBoard_<version>_x64-portable.zip.sha256`（不单独放入裸 `trellis-board-client.exe`）。
  - 每次导出前清空 `outputs/` 目录中的历史文件，保证导出完成后 `outputs/` 根目录下**恰好只有**本次构建的上述 3 个文件，避免残留旧版本 ZIP/校验文件影响 Jenkins 归档或自动发布脚本。
- R3（产物一致性校验与清单规范化）：
  - 新增跨平台 Node 导出脚本（如 `scripts/export-client-outputs.mjs`），在导出前校验：
    - 源文件 `latest.json`、预期版本的 `.zip` 和 `.zip.sha256` 均存在；
    - 兼容并去除 `latest.json` 可能携带的 UTF-8 BOM，解析为合法 JSON；
    - `latest.json.version` 与 `packages/desktop/src-tauri/tauri.conf.json` 中的版本号一致；
    - `latest.json.file` 等于目标 `.zip` 文件名；
    - `latest.json.size` 等于目标 `.zip` 实际字节数；
    - `latest.json.sha256` 与 `.zip.sha256` 首列哈希均等于实际计算出的 `.zip` SHA-256（小写 64 位十六进制）。
  - 任意校验失败时以非零退出码终止，且不留下不完整或损坏的 `outputs/` 产物；写出 `outputs/latest.json` 时确保为无 BOM 的 UTF-8 内容。
- R4（Jenkins Windows 跨 Make / 跨 Shell 兼容）：
  - `Makefile` 使用标准 POSIX Make 语法（recipe 使用 Tab 缩进，文件使用 LF 行尾），不内联依赖特定 Shell 的 `rm -rf` / `cp` / `mkdir -p` / PowerShell 语法，文件清理与导出逻辑统一交给 Node 脚本执行。
  - 默认通过 `NODE ?= node`、`YARN ?= $(NODE) .yarn/releases/yarn-3.5.0.cjs` 调用工具链，并支持通过 Make 变量覆盖（如 `NODE`、`YARN`、`OUTPUTS_DIR`），确保在 GNU Make、BusyBox Make 及 `cmd.exe`/Git Bash/PowerShell 环境下均可稳定运行。
- R5（可组合的独立目标）：
  - 默认 `make` 不运行测试；单独提供测试目标（如 `test-rust` / `test`）供 Jenkins 按需调用。
  - 同时提供细粒度目标（`install`、`desktop-ui`、`desktop`、`portable`、`outputs`、`build`（跳过 `install` 的构建+打包+导出）、`clean`（清理 `outputs/`）、`help`），方便本地排查与 CI 分阶段复用。
- R6（仓库忽略与格式化防污染）：
  - 将 `/outputs/` 加入根目录 `.gitignore`，避免构建产物污染 Git 工作区。
  - 将 `outputs` 加入根目录 `.oxfmtrc.json` 的 `ignorePatterns`，避免生成 `outputs/latest.json` 后导致 `yarn format:check` / `yarn test --scope=lint` 误报失败。
- R7（文档同步）：
  - 在 `docs/client-auto-update.md` 补充 Jenkins Windows 节点通过 `make` 构建并从 `outputs/` 收集更新产物的说明。

## Acceptance Criteria

- [ ] AC1：仓库根目录存在 `Makefile`（LF 行尾、Tab 缩进），默认目标顺序覆盖 `install` → `desktop-ui` → `desktop`（`--skip-ui`）→ `portable` → 导出到 `outputs/`；`make -n` 干跑输出清晰且无语法错误。
- [ ] AC2：独立导出脚本（`scripts/export-client-outputs.mjs`）具备自动化单元测试（位于 `scripts/test/`），覆盖：正常导出三件套、导出前清理 `outputs/` 旧文件、去除 `latest.json` UTF-8 BOM、以及缺失文件 / 版本不匹配 / 文件名不匹配 / 文件大小不匹配 / SHA-256 不匹配等错误场景，且 `yarn test --scope=scripts` 全绿。
- [ ] AC3：在本机实际执行 `make outputs`（配合真实或刚打包的便携产物）以及端到端验证 `make` 链路后，`outputs/` 目录下恰好包含 `latest.json`、`TrellisBoard_<version>_x64-portable.zip`、`TrellisBoard_<version>_x64-portable.zip.sha256` 三个文件，且三者版本、大小与 SHA-256 全部一致、`outputs/latest.json` 无 UTF-8 BOM。
- [ ] AC4：`make test-rust`（或对应测试目标）可独立执行，默认 `make` 不执行测试；`make clean` 可干净移除 `outputs/`。
- [ ] AC5：`outputs/` 生成产物后，`git status --short` 不显示 `outputs/` 为未跟踪文件，且 `yarn test --scope=lint`（含 `oxfmt --check .`）保持通过。
- [ ] AC6：新增/修改的受跟踪文件全部符合 LF 行尾要求（`git ls-files --eol` 无新增 `i/crlf`）。
- [ ] AC7：`docs/client-auto-update.md` 已同步补充 `Makefile` 使用与 `outputs/` 产物说明。

## Out of Scope

- 不修改客户端自动更新协议或服务端 `/client-updates/` 端点（维持现行便携 ZIP 更新机制）。
- 不在 `outputs/` 中单独放置裸 `trellis-board-client.exe` 及其独立哈希文件。
- 不在默认 `make` 流程中运行单元测试（测试通过独立 target 按需执行）。
- 不在 `Makefile` 中自动递增/改写仓库版本号，不执行 `git commit` / `git tag` / `git push` 或远程 SSH/SCP/MinIO 上传发布。
- 不替换或移除现有的 `.github/workflows/windows.yml` 或 `scripts/release-desktop.mjs`。

## Notes

- 轻量任务：`task_type=simple`，PRD-only（无需 `design.md` / `implement.md`）。
- 本任务 `work_type=backend`（用于归类非前端构建/CI 工具任务），不改动任何服务端 HTTP API；Phase 2 收尾时 `{TASK_DIR}/api-e2e-report.md` 标注 `not applicable` 及原因即可。
