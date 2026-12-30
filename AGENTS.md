# ashbal

Attendance, memorization, points, messaging, and bilingual AI assistant app (`NasoohOlabi/Ashbal`): React/TypeScript + Vite frontend, Rust web server (`rust-sync`) and Telegram worker (`rust-telegram`) sharing `rust-agent`/`rust-common`, same-origin HttpOnly Better Auth sessions (`neon_auth` schema), OAuth/MCP, and Railway Postgres.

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
- **Commits, hooks, PRs, or releases:** [CONTRIBUTING.md](CONTRIBUTING.md), [docs/releases.md](docs/releases.md)

## Hard invariants

- **Single-destination rows and cards:** Make the whole surface one keyboard-accessible link or button, including the icon, value and padding. Use its visible heading as the label. Never add a separate “View”, “Open” or “Details” control for the same destination. Keep unavailable summaries static and independent actions separate.

- **Schema:** Keep schema changes additive and backward-compatible with rollback across `neon/*.sql` and `railway/*.sql`; add a table only for a concrete requirement.
- **Access:** Role approval is server-owned (signup grants no access). Students receive only their own projected attendance—never notes, flags, or raw events.
- **Events and attendance:** Append events only, permit only `GET`/`POST` on teacher transport, reference existing event IDs in corrections, and project strictly in DB sequence order (never device clocks). Attendance choices and totals are `Present`, `Absent`, and `Excused`; project legacy early/late marks as `Present` while preserving raw payloads and retry identity.
- **Secrets and real data:** Keep real roster data, credentials, tokens, and database URLs out of Git, query params, assets, fixtures, screenshots, and logs. Disable traces during live Auth checks.

## UI changes

Before editing, inspect the rendered screen with the affected role, data and feature flags. Map existing navigation and actions. Follow [UI flow and navigation](CODING_STANDARDS.md#ui-flow-and-navigation). Use [verify-halaqa](.agents/skills/verify-halaqa/SKILL.md) to compare whole screens and have an independent reviewer (a separate agent or person) inspect the actual images. Block merge on missing evidence or visual defects. Fix and repeat review after visual changes. Record the [review evidence](CONTRIBUTING.md#visual-review) in the PR description.

## Verification and tooling

- **Reading project context:** Batch independent reads in one shell call. For example, use `Get-Content -LiteralPath 'AGENTS.md','CODING_STANDARDS.md','docs/architecture.md' -Encoding utf8` or one `rg -n` across the relevant paths. Select sections of large files and keep output bounded. Recheck mutable state before acting on it.
- **Journeys:** For route, role, workflow, recovery or coverage changes, add one feature-specific file in [docs/journeys/](docs/journeys/) named after the change. Record the affected role, path, expected result and executable check. Reuse that file for follow-ups in the same PR. Leave shared indexes alone. Search the folder for prior guidance.
- **Fast iteration, clean gates:** Run focused unit/Playwright checks while iterating, and open draft PRs early to use the parallel CI shards. Keep unrelated defects separate. Run `bun run verify` before handback (plus [Halaqa verification](.agents/skills/verify-halaqa/SKILL.md) across desktop, phone portrait, and 800×360 Android landscape in English and Arabic for UI changes). Run local Rust/Postgres suites when touching `rust-*`, `neon/`, `railway/`, or `server/`. `.husky/pre-commit` and `.husky/pre-push` already run `verify` and `security:history`. Run `bun run verify:release` once per stable promotion candidate. Repeat if the candidate changes or the gate fails. Record any provider checks that cannot run locally.
- **Waiting for results:** Use PR check notifications when available. For local commands, collect the existing process result as soon as it exits. For deployment readiness, add `--wait <seconds>` to the intended `bun run verify:live` command. Use either `--site <slug>` for all configured services or explicit service options, never both. Avoid fixed sleeps before checking status. A timeout is inconclusive, so inspect the current run before retrying. Keep all required checks.
- **Windows Rust builds:** `rustfmt` runs natively on Windows. For `cargo check`, `cargo clippy`, and `cargo test` (and any unattended Rust server tests), run inside Docker (`rust:1.95-bookworm`) with `bash -c` (never `bash -lc`, which resets `PATH`), host ports bound to `127.0.0.1`, and a persistent Docker volume (`ashbal-cargo-cache`) mounted for `CARGO_HOME` and `CARGO_TARGET_DIR` so dependencies do not rebuild cold. Use [`scripts/start-dev.ps1`](scripts/start-dev.ps1) for attended manual browser checks.
- **Scratch artifacts:** Put temporary builds, deps, and disposable DBs in `.artifacts/scratch/<task>-<id>/` (or a unique OS temp dir), check free space before large runs, and scope `TEMP`/`TMP` to the process. Keep drive roots clear; stop task processes and remove task-owned scratch before handback and again after PR merge, reporting any retained paths.

## Delivery (`v0.1.0`)

Standing owner authorization—complete without asking again unless the task is scoped otherwise:

1. Commit completed work on a branch and push.
2. Merge the PR into `main` after required CI passes.
3. Deploy via Railway with **Wait for CI** enabled, then run `bun run verify:live -- --sha <main-sha>` (adding `--service ashbal-telegram` when Telegram changed) plus any affected behavioral check, and report results and limits.
