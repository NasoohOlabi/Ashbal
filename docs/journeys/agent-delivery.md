# Agent delivery workflow

**Role:** Maintainer or coding agent iterating in a worktree, opening a PR, merging to `main`, and verifying Railway deployment.

## Path

1. **Preflight:** In a fresh worktree, run `node scripts/doctor.mjs` (add `--rust` or `--live` when needed). Run `bun install --frozen-lockfile` only on a fresh worktree or when dependency inputs change. Batch reads with PowerShell literal path arrays. Start log reads with failure lines and artifact paths, expanding when extra context is needed.
2. **Local checks and offline coverage:** Use focused unit/Playwright checks while editing. `bun run verify` runs `bun run verify:offline:coverage` first so missing or renamed offline coverage fails locally before expensive checks.
3. **Shared CI and overlapping PRs:** Before fixing a shared CI or dependency failure, search open PRs and recent `main` for the package, version, and failing check. Claim one fix PR, link dependents, refresh affected branches once after it lands, and avoid duplicate lockfile edits. Treat shared paths across open PRs as a coordination signal and inspect overlapping hunks before merging.
4. **PR evidence and protected paths:** Record verification and independent [visual review](../../CONTRIBUTING.md#visual-review) in the PR description and a per-feature `docs/journeys/<feature>.md` note. Leave `docs/work-log.md` untouched (CI blocks edits). Edit `docs/user-journey-sitemap.md` only with a `Journey migration: <reason>` line in the PR description.
5. **Hook proof without duplicate runs:** A recorded passing `.husky/pre-push` (`verify` + `security:history`) on the final unchanged revision supplies local proof—do not rerun `verify` redundantly. If hooks are absent or bypassed, run missing checks explicitly and record the final revision, checks, results, and any exceptions in the delivery summary. Keep CI (`Verify` and `Visual review`), visual review, Rust/Postgres, and live gates intact.
6. **Pre-merge check:** Run `git fetch origin main` then `node scripts/check-merge.mjs origin/main HEAD [peer-ref ...]`. Resolve conflicts, stop if the merge tree matches `main` (check for unique work before retiring a redundant PR), inspect warned shared paths, and coordinate one owner if a peer produces an identical merge tree.
7. **Deploy, timeouts, and timing:** After `Verify` and `Visual review` pass and the PR merges, verify the Railway rollout with `bun run verify:live -- --sha <main-sha> --wait 300` (adding `--service ashbal-telegram` when Telegram changed, or `bun run verify:live -- --site <slug> --sha <main-sha> --wait 300` for all configured services, never combining `--site` with explicit service/target flags). Collect local command results as soon as they exit, avoid fixed sleeps before checking status, and treat any timeout as inconclusive by inspecting the current run before retrying. Check per-job wait, run, and preview-build seconds in the `Verify` GitHub workflow summary before changing shards, caches, or runner capacity.
8. **Routine handback:** Check your owned linked PR before handing back. Keep an active watch while checks are pending and resume through merge and `verify:live` unless the user waived delivery (PR-only request) or another owner took over.
9. **Repository audit (`check-delivery.mjs`):** Reserved for periodic repository audits, not routine single-PR handbacks. Fetch all paginated project-scoped threads with `t3_thread_list` (`includeSubagents: true`), project only `status`, `movedTo`, and `pullRequests` per thread into one JSON array, and pipe it via stdin into `node scripts/check-delivery.mjs`. It flags open linked PRs whose owner thread reached a terminal state with no active watch. Verify waivers and ownership handoffs manually.

## Expected result

- Zero duplicate dependency PRs, zero identical-tree merges, and explicit hunk coordination on overlapping PRs.
- Zero routine edits to `docs/work-log.md` and explicit `Journey migration: <reason>` lines for sitemap migrations.
- Missing or renamed offline coverage fails locally in `bun run verify` before CI.
- Owned pending PRs remain watched through delivery unless waived or transferred, and periodic audits flag any unowned open PRs.
- All local, CI, visual, Rust/Postgres, and live verification gates remain enforced.

## Executable checks

- `node scripts/doctor.mjs` (plus `--rust` / `--live` as applicable)
- `bun run verify:offline:coverage` and `bun run verify`
- `bash scripts/test-ui-review.sh` (and `bash scripts/check-ui-review.sh origin/main HEAD < pr-body.md`)
- `git fetch origin main` then `node scripts/check-merge.mjs origin/main HEAD [peer-ref ...]`
- `bun run verify:live -- --sha <main-sha> --wait 300` (or `bun run verify:live -- --site <slug> --sha <main-sha> --wait 300`)
- Repository audit only: pipe paginated `t3_thread_list` (`includeSubagents: true`) records projected to `{ status, movedTo, pullRequests }` as one JSON array into `node scripts/check-delivery.mjs`
