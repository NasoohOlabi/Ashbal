# T3 multi-thread coordination

**Role:** Any T3 Code agent starting or resuming in Ashbal (top-level coordinator, peer top-level worker, or delegated child).

## Path

1. **Startup and resume election (`ashbal-coordinator`):** On turn 1 before editing or opening PRs, on resume or after a PR watch wakes the thread, and before assigning work if inactive, paginate project-scoped `t3_thread_list` (`includeSubagents: true`, `statuses: ["running", "starting", "queued", "preparing", "waiting"]`—reading `.structuredContent` in `functions.exec`). Project only `{ threadId, status, parentThreadId, waitingForInput, blockedOnThreadWait, readOnly, movedTo }` (with `movedTo` as boolean and `currentThreadId`/`projectId` from the envelope; no titles, logs, or secrets) and pipe into `node scripts/coordinate.mjs`.
2. **Role routing and delegation:**
   - `child`: route only to `coordinatorId` (`parentThreadId`), with no election or recursive spawning.
   - `coordinator`: own batching (`ashbal-batch`), delivery/CI consolidation (`ashbal-delivery`), concise worker acknowledgments, and proactive parallel delegation (`orchestrator_capabilities` once before `delegate_task` with `isolation: "worktree"`, or allowed native subagents); only running, writable, unmoved, unblocked top-level threads can lead.
   - `worker`: read the coordinator thread via `t3_thread_read`, send one concise `t3_thread_send` (`mode: "steer"`) with scope, paths, PR, and owner request, and investigate read-only while pending without waiting indefinitely or starting duplicate overlapping edits.
3. **Burst batching (`ashbal-batch`):** Group 5–10 related screenshot/dictation polish and workflow items into one worktree + PR, forward worker screenshots belonging to an assigned owner's active batch via `t3_thread_send_attachments` when available and safe, isolate structural/schema/auth/security changes into dedicated PRs, apply the soft cap of 3 active worktrees and 2 open PRs to **active coordinated feature work only** (excluding idle worktrees, Dependabot, and unrelated PRs) without indefinite waiting, capture one shared pre-edit UI baseline per affected screen (`verify-halaqa`), and freeze batch scope at verification.
4. **Delivery consolidation (`ashbal-delivery`):** Claim one owner for shared CI/dependency failures, run `node scripts/check-merge.mjs origin/main HEAD [peer-ref ...]` before merging, keep T3 PR links/watches with the PR owner and all existing verification/visual gates intact, and consolidate Railway `verify:live -- --sha <main-sha> --wait 300` checks across tightly landed PRs.
5. **Takeover, watch release, and fallback:**
   - Absent owner returns `{ role: "worker", coordinatorId, needsConfirmation: true }`. Verify via `t3_thread_read`: append its actual inactive status to fresh input and rerun to replace atomically, or pass `confirmedGone: coordinatorId` after two failed reads.
   - Keep PR watches on the PR owner and release the coordinator role separately (`node scripts/coordinate.mjs --release`, owner-only `{ released: boolean }`) **before** calling `watch_pull_request` (which ends the turn); re-elect on wake.
   - When T3 tools are absent or the helper fails, fall back cleanly to single-thread `docs/journeys/agent-delivery.md`. Inspect running pre-skill threads with `t3_thread_read` and avoid overlapping their paths/PRs.

## Expected result

- One running, writable, top-level coordinator holds an atomic local claim in `<git-common-dir>/ashbal-coordinator.sqlite` per checkout, with zero tracked coordination files in Git.
- Re-election runs on resume/after watch and before assigning work if inactive; coordinator role is released before `watch_pull_request` while PR watches stay with their owners.
- Child threads never elect or steal leadership; ineligible top-level threads never lead; absent owners require `t3_thread_read` verification or double-failure `confirmedGone`.
- Rapid screenshot/dictation bursts consolidate into coherent PRs with frozen baselines, safe screenshot forwarding (`t3_thread_send_attachments`), active-feature-only soft caps, no indefinite waiting, and proactive parallel delegation (`orchestrator_capabilities` -> `delegate_task`).
- Shared CI failures, merge checks, PR watches, and Railway live checks stay consolidated with all existing repository gates preserved.

## Executable checks

Run the automated coordination suite and merge/format gates:

- `bun run test tests/coordinate.test.mjs` — verifies concurrent 6-thread burst election (one `coordinator`, five `worker`s), per-project isolation, child routing (`parentThreadId`), absent-owner `needsConfirmation: true`, verified inactive-status takeover (`completed`, `waiting`, `waitingForInput: true`), `confirmedGone` takeover only when owner is absent, missing-status rejection, and owner-only `--release` (`{ released: true | false }`).
- Ineligible top-level guard: piping a top-level thread with `readOnly: true`, `status: "waiting"`, `movedTo: true`, `waitingForInput: true`, or `blockedOnThreadWait: true` into `node scripts/coordinate.mjs` (without `--release`) exits non-zero (`Expected an active writable T3 thread`) and never claims leadership.
- `git fetch origin main` then `node scripts/check-merge.mjs origin/main HEAD [peer-ref ...]`
- `bun x --no-install prettier --check AGENTS.md .agents/skills/ashbal-coordinator/SKILL.md .agents/skills/ashbal-batch/SKILL.md .agents/skills/ashbal-delivery/SKILL.md .agents/skills/verify-halaqa/SKILL.md docs/journeys/t3-coordination.md`
