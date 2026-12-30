# Contributing

Start with [AGENTS.md](AGENTS.md) and [CODING_STANDARDS.md](CODING_STANDARDS.md). Use PowerShell and Bun 1.4.5 for dependencies and tooling commands. Keep Node.js 24 available for development tools. CI installs from `bun.lock`.

```powershell
bun install --frozen-lockfile
bun run setup:security
bun x --no-install playwright install chromium
bun run verify
```

`bun run format:check` caches successful checks by file content in `.artifacts/prettier-check.cache`. The separate cache survives staged formatting. Run `bun x --no-install prettier --check .` for a fresh scan. Clear the cache if adding or updating Prettier plugins.

`bun install` enables Husky hooks. The secret scanner bootstrap downloads pinned Gitleaks 8.30.1, verifies its release SHA-256, and caches it in `%LOCALAPPDATA%/ashbal-tools/gitleaks/8.30.1/` (or `$XDG_CACHE_HOME`) so fresh worktrees reuse it without re-downloading. Pre-commit formats staged files (`prettier` and `rustfmt`), scans staged changes, typechecks, tests and lints. Pre-push verifies the build and scans all local Git history. Missing scanners fail closed. CI also runs Ruff formatting, Python lint, workbook preparation tests, Rust `rustfmt` and `clippy -- -D warnings`, and all database integration suites on disposable PostgreSQL databases. The lint gate covers repository JavaScript and TypeScript (including `jsx-a11y`) and fails on warnings and obsolete suppressions. A separate advisory pass (`bun run lint:actions`) warns about visible labels and missing tooltips or accessible names on common Lucide action buttons. These suggestions do not fail verification. CI independently repeats checks; local hooks are convenience gates, not a security boundary. Keep the `source-map-js` override until its parents resolve a patched version without it.

GitHub Actions runs the core checks, the production web image, native web and ledger checks, the strict offline audit, and ten Playwright shards in parallel on standard Linux runners. `Verify` requires every job to pass on PRs and on `main`. Each shard uploads its own HTML report and keeps failure traces. Run `bun run verify:ui --shard=1/10` to reproduce an individual shard locally, or omit `--shard` for the full browser suite. Shards 2 and 3 reuse the browser build for the [socket-loss checks](docs/sync-verification.md#reproducing-the-checks) on Firefox and WebKit. Chromium runs the same test in the regular and offline suites.

`bun run typecheck` uses TypeScript project build mode. The application and tooling projects keep incremental build information in `node_modules/.tmp/`, so repeat runs can reuse it. Before adopting Bun 1.5's `bun check -i`, use the [type-check benchmark](scripts/performance/README.md#benchmark-a-type-checker) to compare timing and diagnostic coverage.

Keep the `better-call` override aligned with the exact version required by `better-auth`. A second version can cause Bun to install separate copies of `@better-auth/core` with incompatible plugin types. Recheck a clean frozen install and both TypeScript projects when upgrading Better Auth.

If you installed the previous lockfile with Bun 1.4.5 and see plugin type errors in `server/index.ts`, check for stale copies under `node_modules/better-auth/node_modules`. Move that nested directory aside, rerun `bun install --frozen-lockfile`, then run `bun run typecheck --force`.

Plain `cargo test` reports the web database cases as ignored. To run them alongside unit tests, the native job runs `cargo test --locked --manifest-path rust-sync/Cargo.toml -- --include-ignored` with `TEST_RAILWAY_DATABASE_URL` pointed at a migrated disposable PostgreSQL 17 database. Set `TEST_SESSION_OUTAGE_DATABASE_URL` to a separate migrated database for the test that locks the session table. The job also runs the shared Rust tests against the web lockfile and `psql -X -v ON_ERROR_STOP=1 -f tests/compact-attendance.sql` against an empty database for migration and rollback from legacy storage. The production web-image job checks grade writes independently on cloned databases. Its test role needs permission to create and drop disposable databases.

The WhatsApp job checks formatting and runs its locked tests on Rust 1.95.0 when the standalone worker, root Rust configuration, Git attributes or validation workflow change. Keep its input list current if the worker starts consuming shared files. Manual runs and unavailable comparisons run the full checks. A separate Telegram job builds the worker image and runs its Rust tests when the worker, shared crate, Docker build inputs or validation workflow change. Changes to the MCP tool catalog, Node storage compatibility fixture or its tooling also run the Rust tests. A manual Validation run forces both steps. Update the path lists in `.github/workflows/ci.yml` when adding build or test inputs outside the two crates.

CI builds the production web image once. The parity and offline checks load the same compressed image by artifact ID. Only main pushes populate the BuildKit layer cache. If the image expires after one day, rerun the full workflow to rebuild it.

The web Dockerfile builds locked third-party Cargo dependencies in a layer keyed by the manifests and lockfile. It removes the temporary local crate outputs before compiling the application sources. Source-only edits can reuse the dependency layer on Railway and local Docker builds.

CI runs the Rust audit, formatting and Clippy job alongside the native database tests. Both jobs must pass. Each runner reuses compatible Cargo artifacts across manifests within its own job. The audit checks every `rust-*/Cargo.lock`. The shared crate uses the web lockfile. To reproduce a finding, run `cargo audit --file rust-sync/Cargo.lock` with the affected lockfile path. Advisory warnings remain visible and vulnerabilities fail the job.

The release audit is `bun run security:audit`. See [Security](SECURITY.md) for the pinned picomatch backport and its checked, advisory-specific exception.

## Visual review

For UI changes, follow the [screen review procedure](.agents/skills/verify-halaqa/SKILL.md#compare-ui-changes). After independent review, run `bash scripts/check-ui-review.sh origin/main HEAD --revision` and fill in these three consecutive lines in the PR description. Keep synthetic screenshots in verification artifacts and identify the run or report attachments.

- UI placement — identify the existing controls and why each new action belongs there.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots, evidence location and regression test.
- UI approved — paste the full revision, then name the independent reviewer and summarize their findings.

The separate `Visual review` check reads the PR description for JSX, TSX, styles, HTML and public visuals. Test locally with `bash scripts/check-ui-review.sh origin/main HEAD < pr-body.md`. A later UI edit requires a fresh review and revision. Editing the PR description reruns only `Visual review`. Code pushes run both workflows. Reviewers must inspect the images and reject unresolved defects. Apply the same review to visible changes through other file types.

## Atomic Git work

1. Inspect `git status --short` and the existing diff. Preserve unrelated work. Prefer harness-managed worktrees for parallel threads. Ask before running `git worktree add` inside an active user checkout.
2. Create a descriptive `feat/`, `fix/`, `docs/` or `chore/` branch from the intended base. Give each worker disjoint file ownership. The orchestrator is the sole committer in a shared checkout.
3. Make one coherent user outcome or setup change. Keep behavior documentation and meaningful tests with the implementation. Summarize the change, verification and limitations in the PR.
4. Run `bun run verify`; use the verification skill for affected UI paths, and run local Rust/Postgres suites when touching `rust-*`, `neon/`, `railway/`, or `server/`. Reserve `bun run verify:release` for release promotion rather than repeating it on every routine PR. Stage named paths or hunks, inspect `git diff --cached`, then `git diff --cached --check`. Never stage everything indiscriminately.
5. Commit with a short imperative subject and a body explaining what changed, why and actual checks. Split unrelated units. Interrupted work gets a clearly labeled WIP commit naming remaining work and failed checks.
6. Complete the development delivery sequence authorized in `AGENTS.md`: push completed work, merge its PR into `main` after required checks pass, then run `bun run verify:live -- --sha <main-sha>` to verify the exact-main Railway deployment and health alongside affected behavior. Verify the resulting commits and final status; report hashes, deployment proof, uncommitted paths and their ownership. Preserve history; amend/rebase/force-push only when authorized. If blocked, name the exact failed command and affected paths.

## Pull requests

Use the PR template: concrete outcome, linked acceptance/task ID, proof, remaining risks and rollback. All feature and documentation PRs target `main` during the v0.1.0 development release. Nightly builds and deployments remain disabled until the owner explicitly requests them. Keep the diff focused and credentials absent. Both `Verify` and `Visual review` must pass. Review confirmed risks against surrounding code, resolve conversations, then squash merge; a separate human approval is encouraged but not required for this single-maintainer repository. Draft/WIP PRs are not release candidates.

Release policy lives in [docs/releases.md](docs/releases.md). Agents read the root instruction file instead of duplicating policy in model-specific files. Future UI work records checks in an individual [journey note](docs/journeys/); `maintain-verification-skill` audits it when requested.

CI and `verify:release` use `bun run security:audit`. It prints every finding and applies only the dated development-only exception documented in [SECURITY.md](SECURITY.md); production findings and all other advisories fail. A direct `bun audit` reports registry findings for the published package version.
