---
name: ashbal-batch
description: Group rapid Ashbal screenshot or dictation bursts (5-10 items) into coherent worktree and PR batches, route worker screenshots to the assigned owner, isolate structural or security changes, enforce active feature worktree/PR soft caps without indefinite waiting, and freeze scope at verification. Activate automatically when coordinating burst requests or deciding worktree and PR lanes.
---

# Ashbal Burst Batching

Absorb rapid user screenshot and dictation bursts (typically 5–10 consecutive requests) into clean, reviewable worktree + PR lanes instead of spawning one worktree and PR per prompt.

## Grouping, routing, and isolation

- **Group related polish and workflow work:** Combine UI polish, copy/RTL fixes, layout adjustments, and adjacent workflow tweaks touching the same screen, role, or flow into **one worktree + one PR**.
- **Route worker screenshots to the assigned owner:** When a worker receives a user screenshot belonging to an assigned owner's unfrozen batch, forward it to that owner thread via `t3_thread_send_attachments` (with a stable `clientRequestId` and concise scope note) where the tool is available, within mode limits, and safe (no secrets or real roster data). If unavailable or unsafe, keep the item local or summarize the visual defect cleanly.
- **Isolate high-risk changes:** Keep **structural refactors, schema/migration edits (`neon/*.sql`, `railway/*.sql`), auth/access-control changes, and security fixes** in their own dedicated worktree + PR—never bundle them with opportunistic UI polish.
- **Honor explicit user ownership:** When the user specifies a thread, branch, worktree, or PR for an item, keep it where the user placed it.

## Concurrency soft caps

Maintain a project-wide soft cap of **3 active worktrees** and **2 open PRs** for **active coordinated feature work only**—exclude idle worktrees, Dependabot PRs, and unrelated or pre-existing user PRs:

1. Check active coordinated lanes before opening a new worktree or PR; attach compatible work to an existing unfrozen batch first.
2. When active coordinated feature work reaches 3 worktrees or 2 open PRs, prefer queuing new independent items for the next wave while continuing read-only investigation or verification on open lanes.
3. **Never wait indefinitely:** If existing PRs are blocked externally or waiting on user action, do not stall—proceed with safe read-only prep or open the needed isolated lane rather than blocking progress indefinitely.

## Freeze at verification

1. **Pre-edit baseline:** Before the first UI edit in a batch, capture one shared pre-edit baseline per affected screen or surface following [verify-halaqa](../verify-halaqa/SKILL.md#compare-ui-changes).
2. **Freeze point:** Once a batch enters final verification (`verify-halaqa` after-screenshots/independent visual review, `bun run verify`, or PR ready for merge), declare the batch **frozen**.
3. **Spillover:** Route late-arriving burst items to the next unfrozen batch rather than reopening a frozen PR and invalidating its visual review revision or CI run.

## Parallel delegation and boundaries

- Proactively delegate parallel independent slices (disjoint feature files, test suites, or independent visual reviews) when it shortens delivery: call `orchestrator_capabilities` once per thread before the first `delegate_task` (`isolation: "worktree"` for separate checkouts), or use allowed native subagents within runtime limits. Launch top-level threads (`t3_thread_launch` / `create_threads`) only when the user explicitly requests one.
- Keep batch assignments ephemeral in coordinator/worker thread messages (citing threads by verbatim T3 `link`)—never track batch state in a committed file.
- Preserve every existing gate (`bun run verify`, independent [verify-halaqa](../verify-halaqa/SKILL.md) visual review, and Rust/Postgres suites for backend/schema changes).
