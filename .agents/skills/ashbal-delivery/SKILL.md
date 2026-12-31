---
name: ashbal-delivery
description: Consolidate shared CI failures, merge sequencing, PR watches, and Railway live deployment verification across active Ashbal T3 threads while preserving all repository gates and T3 links. Activate automatically when coordinating PRs, CI fixes, merges, or rollouts across threads.
---

# Ashbal Coordinated Delivery

Apply multi-thread delivery oversight on top of the single-PR workflow in [docs/journeys/agent-delivery.md](../../../docs/journeys/agent-delivery.md) and [CONTRIBUTING.md](../../../CONTRIBUTING.md).

## Shared CI ownership

1. Before editing lockfiles, dependencies, or workflow configs for a shared CI failure, check active coordinator state, open PRs, and recent `main`.
2. Assign **one owner** for the fix PR; peer threads link their dependent PRs, continue independent local/UI work while waiting, and refresh once after the fix merges. Avoid duplicate dependency or lockfile PRs.

## Consolidated checks and merge ordering

1. Before merging any PR, run `git fetch origin main` and `node scripts/check-merge.mjs origin/main HEAD [peer-ref ...]`.
2. Treat shared-path warnings as a sequencing check: inspect overlapping hunks, agree on merge order with the coordinator, and stop if a peer produces an identical merge tree.
3. Preserve all required gates without exception: `.husky/pre-push` (`verify` + `security:history`) recorded on the final unchanged revision (or explicit missing checks), `Verify` and `Visual review` CI checks, independent [verify-halaqa](../verify-halaqa/SKILL.md) review for UI changes, and local Rust/Postgres suites when touching `rust-*`, `neon/`, `railway/`, or `server/`.

## Consolidated Railway rollout oversight

- Keep PR links (`link_pull_request`) and active watches (`watch_pull_request`) with the PR owner; cite threads by their verbatim T3 `link`.
- When coordinated PRs merge into `main` close together, consolidate Railway rollout verification on the resulting `main` SHA rather than running redundant overlapping `verify:live` loops:
  - Run `bun run verify:live -- --sha <main-sha> --wait 300` (add `--service ashbal-telegram` when Telegram changed, or use `--site <slug> --sha <main-sha> --wait 300` for all configured services—never mix `--site` with explicit service/target flags).
  - Verify affected live behavior for every PR landed in that rollout wave, keeping traces off and synthetic data clean.

## Watch release, re-election, and audit

- **Release coordinator before watching:** Because `watch_pull_request` ends your turn, keep the PR watch on the PR owner and call `node scripts/coordinate.mjs --release` (same projected stdin JSON; returns `{ "released": true }`) **separately before** calling `watch_pull_request`, settling, or handing off leadership.
- **Re-elect on wake:** After a PR watch wakes the thread—or whenever resuming from inactivity before assigning work—re-run `node scripts/coordinate.mjs` ([ashbal-coordinator](../ashbal-coordinator/SKILL.md#election-and-lifecycle)) before acting as coordinator.
- Keep `node scripts/check-delivery.mjs` for periodic repository audits, projecting only `{ status, movedTo, pullRequests }` (no titles, logs, or secrets).
