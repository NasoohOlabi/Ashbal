# ashbal

Attendance and tagged-note app (`NasoohOlabi/Ashbal`): React/TypeScript + Vite frontend, Rust web server, same-origin HttpOnly Better Auth sessions (`neon_auth` schema), OAuth, and Railway Postgres.

## Read before changing

- **Deployment, rollback, data transfer, role/roster CLI:** `docs/railway-setup.md`
- **Delivery plan and open work:** `docs/implementation-plan.md`
- **Enrollment or course attendance:** `docs/courses.md`
- **Event semantics or retries:** `docs/architecture.md`
- **Rust routes, storage, Telegram worker, or release gates:** [docs/rust-architecture-audit.md](docs/rust-architecture-audit.md) _(root `Dockerfile` and web router define what ships)_
- **Roster rules and student profiles:** `docs/assigned-roster.md`
- **UI layout, mobile, or URL filters:** `docs/ashbal-design-system.md`, `docs/mobile-and-languages.md`, `docs/url-state.md`
- **Credentials, auth traces, or publishing:** `SECURITY.md`
- **Commits, hooks, PRs, or releases:** `CONTRIBUTING.md`, `docs/releases.md`

## Architecture and data invariants

- **Schema:** Stay within the six application tables (`app_accounts`, `teachers`, `students`, `courses`, `course_enrollments`, `events`); add a table only for a concrete requirement.
- **Access:** Role approval is server-owned (signup grants no access). Students receive only their own projected attendance—never notes or raw events.
- **Roster:** Preserve the full student register, including inactive unassigned students; ignore the unmaintained old/former source flag.
- **Events and attendance:** Append events only, permit only `GET`/`POST` on teacher transport, reference existing event IDs in corrections, and project strictly in DB sequence order (never device clocks). Attendance choices and totals are `Present`, `Absent`, and `Excused`; project legacy early/late marks as `Present` while preserving raw payloads and retry identity.
- **Frontend data:** Parse external data with Zod using named payload variants and schema-derived types. Build the teacher UI with React functions/hooks and Tailwind. Keep view filters in `src/queryState.ts`. Use shared Fuse.js for free-text search and literal matching for structured values (dates, numbers, phones).

## UI and navigation

- **Page flow:** Keep navigation mobile-first and page-oriented. Lists open on saved records; add/edit, course editing, membership, and grading live on dedicated screens. Course membership uses a searchable list with toggle switches; course-context Add student creates student and enrollment atomically, and toggling off preserves history and grades. Skip generic intro copy and repeated role labels, and keep course row actions visible on phones.
- **Responsive layout:** Give distinct values labelled columns on desktop. On phones, eliminate horizontal scroll with compact shared-header tables or scannable list rows and keep primary actions visible. Share rows horizontally where controls fit, then wrap narrowly. Show names only in student selectors, and always show the student's assigned roster group—even inside a course.
- **Controls:** Reuse Base UI, `src/WorkspaceSections.tsx`, `WorkspacePageHeader`, existing panels/actions, and text inputs with numeric `inputMode` plus explicit validation. Default to icon-only buttons (including Back and Export) with a localized accessible name, localized tooltip, ≥44×44 px touch target, and RTL-mirrored directional icons; keep visible labels on record and destination links.
- **PWA and viewports:** Apply [major repaint criteria](docs/pwa.md#major-repaint-criteria) to page, navigation, and save-and-return transitions, and record PWA-update safety in `docs/user-journey-sitemap.md`. Verify UI work across desktop, phone portrait, and 800×360 Android landscape in English and Arabic via [Halaqa verification](.agents/skills/verify-halaqa/SKILL.md).

## Verification and safety

- **Sitemap:** Update `docs/user-journey-sitemap.md` in the same change whenever routes, roles, workflows, recovery paths, or test coverage change.
- **Feedback:** Run focused tests while iterating. Push a coherent first commit and open a draft PR early for parallel Linux shards. Keep unrelated defects separate. Run the full release gate once per stable candidate, repeating after candidate changes or a failed gate.
- **Gates:** Run `bun run verify` before finishing any change (plus `.agents/skills/verify-halaqa/SKILL.md` for UI changes) and `bun run verify:release` before promotion. Record any provider checks that cannot run locally.
- **Windows Rust tests:** Run unattended Rust servers in Docker with host ports bound to `127.0.0.1` so fresh scratch binaries do not trigger Windows Firewall prompts. Use [`scripts/start-dev.ps1`](scripts/start-dev.ps1) for manual browser checks, or a native loopback listener once verified prompt-free; keep firewall settings intact and reserve all-interface native runs for attended sessions.
- **Scratch artifacts:** Put temporary builds, deps, and disposable DBs in `.artifacts/scratch/<task>-<id>/` (or a unique OS temp dir), check free space before large runs, and scope `TEMP`/`TMP`/`CARGO_TARGET_DIR` to the process. Keep drive roots clear; stop task processes and remove task-owned scratch before handback and again after PR merge, reporting any retained paths.
- **Secrets and real data:** Keep real roster data, credentials, tokens, and database URLs out of Git, query params, assets, fixtures, screenshots, and logs. Disable traces during live Auth checks.

## Delivery (`v0.1.0`)

Standing owner authorization—complete without asking again unless the task is scoped otherwise:

1. Commit completed work on a branch and push.
2. Merge the PR into `main` after required CI passes.
3. Deploy via Railway with **Wait for CI** enabled, then verify the exact `main` commit is live, check health and affected behavior, and report results and limits.
