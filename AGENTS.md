# ashbal

Attendance, memorization, points, messaging, and bilingual AI assistant app (`NasoohOlabi/Ashbal`): React/TypeScript + Vite frontend, Rust web server (`rust-sync`) and Telegram worker (`rust-telegram`) sharing `rust-agent`/`rust-common`, same-origin HttpOnly Better Auth sessions (`neon_auth` schema), OAuth/MCP, and Railway Postgres.

## T3 startup coordination

In T3 Code, on turn 1 before editing or opening PRs (and on resume or after a PR watch wakes the thread), run [ashbal-coordinator](.agents/skills/ashbal-coordinator/SKILL.md) automatically without waiting for the user to name it: paginate active project threads via `t3_thread_list`, project only lifecycle fields into `node scripts/coordinate.mjs`, and follow the returned `coordinator`, `worker`, or `child` role (using [ashbal-batch](.agents/skills/ashbal-batch/SKILL.md) for burst grouping and [ashbal-delivery](.agents/skills/ashbal-delivery/SKILL.md) for shared CI, merge, and rollout oversight). If T3 tools are absent, continue with single-thread delivery below.

## Read before changing

- **Code review standards (UI flow, responsive layout, RTL, controls, search, Zod):** [CODING_STANDARDS.md](CODING_STANDARDS.md)
- **Rust web server, storage, and open runtime tasks:** `rust-sync/src/main.rs`, `rust-agent/src/lib.rs`, `rust-telegram/src/main.rs`, [docs/rust-architecture-audit.md](docs/rust-architecture-audit.md) _(root `Dockerfile` and web router define what ships)_
- **Masjid profiles and independent deployments:** [docs/masjid-customization.md](docs/masjid-customization.md), [customize-masjid](.agents/skills/customize-masjid/SKILL.md), [onboard-masjid](.agents/skills/onboard-masjid/SKILL.md)
- **Deployment, migrations, rollback, transfer, role/roster CLI:** [docs/railway-setup.md](docs/railway-setup.md)
- **Event semantics, sync, stale writes, and offline coverage:** [docs/architecture.md](docs/architecture.md), [docs/sync-design.md](docs/sync-design.md), [docs/stale-writes.md](docs/stale-writes.md), [docs/offline-coverage.json](docs/offline-coverage.json)
- **Courses, enrollment, roster, memorization, and points:** [docs/courses.md](docs/courses.md), [docs/assigned-roster.md](docs/assigned-roster.md), [docs/memorization.md](docs/memorization.md), [docs/points.md](docs/points.md)
- **Assistant harness, telemetry, Telegram, MCP, and QR:** [docs/assistant.md](docs/assistant.md), [docs/assistant-quality.md](docs/assistant-quality.md) (`bun run assistant:telemetry`), [docs/telegram.md](docs/telegram.md), [docs/mcp.md](docs/mcp.md), [docs/qr-attendance.md](docs/qr-attendance.md)
- **UI design, mobile/RTL, URL state, and PWA repaints:** [docs/ashbal-design-system.md](docs/ashbal-design-system.md), [docs/mobile-and-languages.md](docs/mobile-and-languages.md), [docs/url-state.md](docs/url-state.md), [docs/pwa.md](docs/pwa.md#major-repaint-criteria)
- **Credentials, auth traces, or publishing:** [SECURITY.md](SECURITY.md)
- **Commits, hooks, PRs, delivery, or releases:** [CONTRIBUTING.md](CONTRIBUTING.md), [docs/releases.md](docs/releases.md), [docs/journeys/agent-delivery.md](docs/journeys/agent-delivery.md), [docs/journeys/t3-coordination.md](docs/journeys/t3-coordination.md)

## Hard invariants

- **Single-destination rows and cards:** Make the whole surface one keyboard-accessible link or button, including the icon, value and padding. Use its visible heading as the label. Never add a separate “View”, “Open” or “Details” control for the same destination. Keep unavailable summaries static and independent actions separate.
- **Schema:** Keep schema changes additive and backward-compatible with rollback across `neon/*.sql` and `railway/*.sql`; add a table only for a concrete requirement.
- **Access:** Role approval is server-owned (signup grants no access). Students receive only their own projected attendance—never notes, flags, or raw events.
- **Events and attendance:** Append events only, permit only `GET`/`POST` on teacher transport, reference existing event IDs in corrections, and project strictly in DB sequence order (never device clocks). Attendance choices and totals are `Present`, `Absent`, and `Excused`; project legacy early/late marks as `Present` while preserving raw payloads and retry identity.
- **Secrets and real data:** Keep real roster data, credentials, tokens, and database URLs out of Git, query params, assets, fixtures, screenshots, and logs. Disable traces during live Auth checks.

## UI changes

When a student or teacher destination changes, check the [Quick tour maintenance checklist](docs/journeys/walkthrough.md). Keep the affected guidance in [the bilingual catalog](src/walkthrough/catalog.ts) current in the same PR. Run `bun run test tests/walkthrough.test.mjs` to compare both tours with rendered navigation.

Before editing, inspect the rendered screen with the affected role, data and feature flags. Map existing navigation and actions. Follow [UI flow and navigation](CODING_STANDARDS.md#ui-flow-and-navigation). Use [verify-halaqa](.agents/skills/verify-halaqa/SKILL.md) to compare whole screens and have an independent reviewer (a separate agent or person) inspect the actual images. Block merge on missing evidence or visual defects. Fix and repeat review after visual changes. Record the [review evidence](CONTRIBUTING.md#visual-review) in the PR description.

## Verification and tooling

- **Preflight and context reads:** Run `node scripts/doctor.mjs` (add `--rust` or `--live` when needed) once in a fresh worktree. Batch independent reads with PowerShell literal path arrays (`Get-Content -LiteralPath 'AGENTS.md','CODING_STANDARDS.md' -Encoding utf8`) or one `rg -n` (avoid Bash brace expansion). Start log reads with failure lines and artifact paths, expanding when extra context is needed, and recheck mutable state before acting.
- **Journeys and protected paths:** For route, role, workflow, recovery or coverage changes, add one feature-specific file in [docs/journeys/](docs/journeys/) (role, path, expected result, executable check) and reuse it for follow-ups in the same PR. Leave `docs/work-log.md` untouched (CI blocks edits). Edit `docs/user-journey-sitemap.md` only with a `Journey migration: <reason>` PR line.
- **Iteration, hooks, and gates:** Run `bun install --frozen-lockfile` only on a fresh worktree or changed dependency inputs. Use focused unit/Playwright checks while editing and open draft PRs early for parallel CI shards. `bun run verify` runs `verify:offline:coverage` first. Record the successful `.husky/pre-push` (`verify` + `security:history`) result for the final unchanged revision instead of rerunning `verify` redundantly, and run missing checks explicitly when hooks are absent or bypassed (never infer hook execution from Git config). Keep [verify-halaqa](.agents/skills/verify-halaqa/SKILL.md), local Rust/Postgres suites (for `rust-*`, `neon/`, `railway/`, `server/`), and CI gates intact. The release owner runs `bun run verify:release` once per stable candidate and again after changes or failure.
- **Coordination, waiting, and timing:** Follow [docs/journeys/agent-delivery.md](docs/journeys/agent-delivery.md) for shared CI failures, overlapping PR hunks, and CI cache or runner measurement. Watch pending PR checks rather than polling, inspect a failing log once per revision, and collect local process results as soon as they exit. Avoid fixed sleeps before checking status. A timeout is inconclusive, so inspect the current run before retrying. For deployment readiness, add `--wait <seconds>` to `bun run verify:live`, using either `--site <slug> --sha <main-sha> --wait 300` for all configured services or explicit service/target options, never both.
- **Windows Rust builds:** `rustfmt` runs natively on Windows. For `cargo check`, `cargo clippy`, and `cargo test` (and any unattended Rust server tests), run inside Docker (`rust:1.95-bookworm`) with `bash -c` (never `bash -lc`, which resets `PATH`), host ports bound to `127.0.0.1`, and a persistent Docker volume (`ashbal-cargo-cache`) mounted for `CARGO_HOME` and `CARGO_TARGET_DIR` so dependencies do not rebuild cold. Use [`scripts/start-dev.ps1`](scripts/start-dev.ps1) for attended manual browser checks.
- **Scratch artifacts:** Put temporary builds, deps, and disposable DBs in `.artifacts/scratch/<task>-<id>/` (or a unique OS temp dir), check free space before large runs, and scope `TEMP`/`TMP` to the process. Keep drive roots clear. Stop task processes and remove task-owned scratch before handback and again after PR merge, reporting any retained paths.

## Delivery (`v0.1.0`)

Standing owner authorization—complete without asking again unless the task is scoped otherwise (full playbook in [docs/journeys/agent-delivery.md](docs/journeys/agent-delivery.md)):

1. Commit completed work on a branch and push. Record the final revision, applicable checks, results, and any local hook exceptions in the delivery summary.
2. Run `git fetch origin main` then `node scripts/check-merge.mjs origin/main HEAD [peer-ref ...]` before merging (fails on conflicts, identical tree to `main`, or equivalent peer merge tree, and warns on shared paths). Merge into `main` after `Verify` and `Visual review` pass.
3. Deploy via Railway with **Wait for CI** enabled, then run `bun run verify:live -- --sha <main-sha> --wait 300` (adding `--service ashbal-telegram` when Telegram changed, or `bun run verify:live -- --site <slug> --sha <main-sha> --wait 300` for all configured services) plus affected behavioral checks, and report results and limits.
4. Before handback, check your owned linked PR and keep an active watch when checks are pending so you resume through merge and `verify:live` unless the user waived delivery or another owner took over. Reserve project-wide `node scripts/check-delivery.mjs` scans for repository audits.
