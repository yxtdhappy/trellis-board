# E2E Report: `.agents` local-only

## Topology

| Item | Value |
| --- | --- |
| Date | 2026-11-29 |
| Client | `TrellisBoard_0.5.22_x64-portable` |
| Client SHA256 | `C80715EC8D06B1331731C594F429E876E6C7BA12CE54C604C4BD441A12B0E8A1` |
| Client process | `trellis-board-client.exe`, CDP port `9301` |
| Board URL | `http://spec-board.weintdata.cn/weint-spec-board/` |
| Web bundle | `assets/main-0SzFFFCh.js` |
| Success fixture | `C:\projects\_trellis-board-e2e\agents-local-only-20261129\repo` |
| Blocked fixture | `C:\projects\_trellis-board-e2e\agents-local-only-20261129\repo-staged` |
| Bare remotes | Isolated local `file://` repositories under the same test root |

The test used the running client's real WebView2 page and Tauri IPC commands. The Computer Use helper was
not usable because its packaged `@statsig/*` dependency paths are URL-encoded; this is recorded as an
environment issue, not a product failure.

## Acceptance Results

| Requirement | Result | Evidence |
| --- | --- | --- |
| Initialization writes an effective local `.agents/` ignore rule | Pass | `git check-ignore -v --no-index` returned exit `0` and `.gitignore:10:/.agents/` |
| Existing tracked `.agents` is recursively untracked | Pass | Before commit `.agents/skills/legacy.md` was tracked; after commit `git ls-files -- .agents` was empty |
| Local `.agents` content and changes survive untracking | Pass | `.agents/skills/legacy.md` still existed with `# Local modified skill` after commit |
| `.agents` deletion is included in the initialization commit | Pass | `初始化trellis` commit `b97998299fd6fc20a93dbe74365825d7210b5bdf` contains `delete mode 100644 .agents/skills/legacy.md` |
| Remote does not contain tracked `.agents` files | Pass | `git ls-tree -r --name-only refs/heads/main` returned no `.agents/` entries |
| Commit and push report ready state | Pass | Client returned `state=ready`, local and remote HEAD both `b97998299fd6fc20a93dbe74365825d7210b5bdf` |
| Repeated commit is idempotent | Pass | Second call returned `ready` with the same local and remote HEAD |
| Unrelated staged changes fail before index mutation | Pass | Client returned `暂存区存在初始化路径以外的改动（unrelated.txt）...` |
| Blocked case preserves tracked `.agents` and remote HEAD | Pass | Local/remote HEAD stayed `4d8601d8dee1230b889ab488f3a73b5269e533d9`; `.agents/skill.md` remained tracked; staged state remained only `M unrelated.txt` |
| Deployed Board bundle contains updated onboarding copy | Pass | `main-0SzFFFCh.js` contains both `旧项目已跟踪该目录时会从 Git` and `只保留在本机并已由` |

## Logs and Cleanup

- Desktop log showed no task-related error. Expected `ls-files --error-unmatch` warnings occurred when
  `.agents` or `.template-hashes.json` were no longer tracked.
- API E2E is not applicable; see `api-e2e-report.md`. This run exercised real Tauri commands and Git
  side effects rather than an HTTP contract.
- The temporary `allowLocalGitRemotes=true` setting used for isolated `file://` remotes is restored to
  `false` after the test.
- The isolated test repositories and temporary Computer Use runtime copies are removed after evidence
  collection.
