---
name: verify-halaqa
description: Verify any Ashbal UI change (attendance, notes, homework, messaging, branding, profiles, roster, courses, points, QR, settings, navigation, or delivery) across desktop, phone portrait, and 800×360 landscape in English and Arabic.
---

# Verify Halaqa

Read root `AGENTS.md` and the affected entries in [features/README.md](features/README.md). Start with the affected role and feature, and capture baseline screenshots before editing. Run from the repository root in PowerShell. Use synthetic data for recorded evidence.

## Launch and diagnose

1. Run `node scripts/doctor.mjs` in a fresh worktree. Run `bun install --frozen-lockfile` only on a fresh worktree or changed dependency inputs, and `bun x --no-install playwright install chromium` when Chromium is missing. Use focused checks while editing. Count a recorded passing `.husky/pre-push` (`verify` + `security:history`) on the final unchanged revision instead of rerunning `bun run verify` redundantly, and run missing checks explicitly if hooks did not run.
2. Launch one synthetic session at a time with a unique evidence label. Omit `-Spec` and `-Grep` for the whole suite.

   ```powershell
   ./.agents/skills/verify-halaqa/drive.ps1 -Label attendance-check -Spec e2e/notebook.spec.ts,e2e/summary.spec.ts
   ```

   The launcher uses `bun run verify:ui`, selects a free loopback port by default and clears database and Rust binary overrides for its child processes. Playwright builds verification mode, waits for its preview URL and refuses to reuse an existing server. Use `-Port` to select a specific free port.

## Compare UI changes

Before implementation, capture the complete viewport with synthetic data that exposes the changed controls. When [ashbal-batch](../ashbal-batch/SKILL.md) groups related UI polish or workflow edits into one PR, capture one shared pre-edit baseline per affected screen or surface before the first edit, freeze batch scope before final after-screenshots and independent review, and route late-arriving changes to the next batch so frozen evidence stays valid. Repeat the same state after implementation in English and Arabic on desktop, phone portrait and 800 × 360 landscape. Include surrounding navigation. Scroll and capture additional views for content below the fold. Open the images and compare hierarchy, grouping, redundant routes, alignment, spacing, clipping and RTL order. Have a separate reviewer inspect the pairs independently. Resolve defects, recapture and repeat review before recording [evidence](../../../CONTRIBUTING.md#visual-review). A passing suite or a component crop alone is insufficient.

## Drive and preserve evidence

For a row or card with one destination, verify that its icon, text and padding open the same view. Check one keyboard focus stop, visible focus and native activation. Reject any extra “Open” or “Details” control or repeated action label. Confirm unavailable summaries have no navigation target.

1. Use the controls and assert the resulting state and side effects in the feature map. The historical `neon` and `roles` browser specs intercept synthetic same-origin Auth and API routes. Simulated install prompts, cameras and emulated phones cover browser behavior.
   Count a complete same-revision run that includes `mobile-landscape` once—inspect `report.json` and attached screenshots before deciding to rerun, because a filtered `-Spec` run may omit `mobile-landscape`. Run `bun run verify:ui --project=mobile-landscape` when missing and extend `@landscape` cases in `e2e/mobile-landscape.spec.ts` when adding a screen or changing its controls. Check the English and Arabic screenshots attached to the HTML report for clipped controls, excess vertical space and horizontal overflow. Benchmark smoke and full profiles exercise landscape through the Docker browser audit.
2. Check `.artifacts/verification/<label>/run.log`, `report.json` and `html/index.html`. The JSON report distinguishes passing, failed and skipped cases. Check coverage for the requested features and projects. Specs that write screenshots to fixed paths may replace those files on a rerun. Copy any screenshots needed as evidence into the run directory.
3. Before retrying a failed drive, inspect its log and report. Check that the run's preview port was released. If it is still listening, identify the process and stop it only if this run started it. Keep the original evidence and use a fresh label and browser state. After a successful retry, confirm both runs' evidence remains readable.

## Run database and provider checks

Use the [Compose stack](../../../README.md#run-it-locally) or the [Docker performance lab](../../../scripts/performance/README.md) for a disposable PostgreSQL database and real local Rust handlers. For database-backed suites, run the commands listed in the feature map directly with their required `TEST_RAILWAY_DATABASE_URL` and Rust binary variables. The synthetic launcher clears those variables by design.

Live provider checks use synthetic accounts and records with tracing off and fixture cleanup. See [Railway setup](../../../docs/railway-setup.md). Record the attempted route and prerequisite for any skipped provider or native-device path.

The release owner runs `bun run verify:release` (adding formatting, security/history, browser and dependency checks) once per stable candidate. Synthetic browser and database checks do not prove live provider behavior.
