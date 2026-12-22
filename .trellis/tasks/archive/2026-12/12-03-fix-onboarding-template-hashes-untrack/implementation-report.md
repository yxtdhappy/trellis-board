# Implementation report

## Changes
- `git/args.rs`: add whitelisted ignored tracked query; optional HEAD inclusion supports staged deletion validation.
- `git/write.rs`: intersect rooted managed pathspecs with Git final ignore rules; remove literal matches in one non-forced cached rm, preserving worktree and refusing index-only differences.
- `git.rs`: export query/removal helpers.
- `onboarding.rs`: initialize_project invokes cleanup after ignore rules for all modes including None; commit/push accepts retained-local-file staged deletions only when recognized configured managed rules and Git final ignore state match.
- `trellis_cli.rs`: derive configured recognized ignore rules from existing platform registry.
- `onboarding/tests.rs`: four real Git regressions covering selected scope, local/unrelated index preservation, index-only refusal before any removal, idempotence, Copilot globs/siblings, exceptions, and push after deletion.

## Verification
- `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml agent::onboarding --bin trellis-board-client`: 34 passed (including 4 new tests).
- `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml agent::git::tests --bin trellis-board-client`: 13 passed.
- rustfmt on all six changed Rust files with edition 2021 and skip_children=true.
- Initial no-default-features test command was a no-op: desktop is required for this repository's test harness. It is not counted as verification.
- Two pre-existing compiler warnings: unused GitWorktree import and dead mock_inbox_server helper.

## Review notes
- Actual initialize_project cleanup call is wired after ignore preparation; regression tests invoke the same helpers rather than executing external Trellis CLI/kit setup.
- commit command has no selected-tool parameter, so recognized explicit existing .gitignore rules determine deletion eligibility; it never accepts arbitrary ignored paths or ordinary staged modifications outside initialization scope.
- Git history is unchanged until normal commit. Local deleted files are not eligible for the added commit exemption, which intentionally requires retained worktree content.
- No commits/task state changes performed by implementer.
