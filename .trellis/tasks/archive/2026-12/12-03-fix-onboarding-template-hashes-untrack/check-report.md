---
mode: independent
agent: trellis-check
session: codex-check-01a23b30-a14b-7cd0-8cb8-9e28e62c5465
base: 74f5af6d4e9e8446f389b48f727902de5c9e5496
scope: packages/desktop/src-tauri/src/agent,.trellis/spec/desktop/tauri-commands/index.md
diff: sha256:29a22579bbad37930087c918f3568a1ff6550a5bcaf95f47cf2e28aef39d823c
---
## Findings (fixed)
- New commit/push deletion validation used line-based porcelain status, which leaves quoted filenames undecoded. Reproduced with `.codex/with space.txt`: status returns a quoted path, while ignored query returns its literal name.
- Added whitelisted NUL-separated staged deletion query (`diff --cached --no-renames --diff-filter=D --name-only -z`), reused existing staged path parsing, and replaced status comparison. Extended real bare-remote push regression with a Chinese filename containing spaces.

## Findings (not fixed)
- No blocking findings remain. Full external Trellis CLI/kit initialization and interactive desktop acceptance were not run; actual initialize_project wiring was inspected, helper behavior and commit/push verified using real Git repositories.
- Existing two compiler warnings (unused GitWorktree import and unused mock_inbox_server) remain outside scope.
- Retained symlinks whose targets are missing are conservatively rejected by existing is_file eligibility check; no data loss. Broadening that eligibility requires a product decision and is not needed for ordinary configuration files.

## Verification
- Full affected package review: desktop Rust only; no API or web contract changes. Existing desktop spec updated by parent. Module line cap guide applies to server/web, not these Rust modules.
- Before review fix: cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml agent:: --bin trellis-board-client: 412 passed.
- After fix: same command with agent::onboarding filter: 34 passed, including Unicode/space deletion push.
- After fix: same command with agent::git::tests filter: 13 passed.
- TypeCheck: Rust compilation through desktop test harness passed.
- Lint/format: rustfmt --check --edition 2021 --config skip_children=true on all seven changed Rust files passed; git diff --check passed.
- Safety inspected: managed rooted glob scope intersected with final Git ignores; literal non-forced rm preserves local content and refuses index-only content; unrelated staged files still blocked at commit.