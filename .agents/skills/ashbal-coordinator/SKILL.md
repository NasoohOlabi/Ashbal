---
name: ashbal-coordinator
description: Automatic startup coordination for every T3 Code agent in Ashbal. Use on turn 1, on resume/after watch, and before assigning work if inactive to elect or register with the project coordinator, route child threads to their parent, verify stale/absent owners before takeover, release before watching PRs, and handle pre-skill or tool-less sessions without requiring the user to name this skill.
---

# Ashbal T3 Coordinator

Coordinate active T3 Code threads in this repository using atomic local claims in `<git-common-dir>/ashbal-coordinator.sqlite` (`node scripts/coordinate.mjs`, zero external dependencies so it runs before `bun install`). Keep all coordination ephemeral in T3 thread messages—never add a shared tracked log file in Git.

## Election and lifecycle

Run `node scripts/coordinate.mjs` on turn 1 before editing or opening PRs, **again on resume or after a PR watch wakes the thread**, and **before assigning work if this thread was inactive**:

1. Call project-scoped `t3_thread_list` (omit `allProjects`) with `includeSubagents: true` and `statuses: ["running", "starting", "queued", "preparing", "waiting"]`, paginating via `cursor` until `nextCursor` is absent or `null`.
2. Project only lifecycle fields—take `currentThreadId` and `projectId` from the list envelope, project `movedTo` as a boolean, and exclude titles, links, messages, logs, and secrets—then pipe into `node scripts/coordinate.mjs`.
3. Only top-level threads that are `running`, writable (`!readOnly`), unmoved (`!movedTo`), and unblocked (`!waitingForInput && !blockedOnThreadWait`) can lead.

### Safe `functions.exec` example (Windows PowerShell)

```js
const threads = []
let cursor
let currentThreadId
let projectId

do {
  const page = (
    await tools.mcp__t3_code__t3_thread_list({
      includeSubagents: true,
      statuses: ['running', 'starting', 'queued', 'preparing', 'waiting'],
      ...(cursor != null ? { cursor } : {}),
    })
  ).structuredContent
  currentThreadId ??= page.currentThreadId
  projectId ??= page.projectId
  for (const t of page.threads ?? []) {
    threads.push({
      threadId: t.threadId,
      status: t.status,
      parentThreadId: t.parentThreadId ?? null,
      waitingForInput: Boolean(t.waitingForInput),
      blockedOnThreadWait: Boolean(t.blockedOnThreadWait),
      readOnly: Boolean(t.readOnly),
      movedTo: Boolean(t.movedTo),
    })
  }
  cursor = page.nextCursor
} while (cursor != null)

const cmd =
  "'" +
  JSON.stringify({ currentThreadId, projectId, threads }).replaceAll("'", "''") +
  "' | node scripts/coordinate.mjs"
const res = await tools.exec_command({ cmd })
if (res.exit_code !== 0) throw new Error(res.output)
text(JSON.parse(res.output))
```

In tool-calling runtimes without `functions.exec`, perform the same pagination via `t3_thread_list` and pipe the same projected JSON into `node scripts/coordinate.mjs`.

## Role rules

- **`child`** (`coordinatorId` is `parentThreadId`): Report only to your parent. Skip election, skip coordinator steering, and skip recursive subagent spawning unless your parent's brief explicitly requires it.
- **`coordinator`**: Lead project-wide batching ([ashbal-batch](../ashbal-batch/SKILL.md)) and shared CI/merge/rollout consolidation ([ashbal-delivery](../ashbal-delivery/SKILL.md)). Acknowledge incoming worker registrations concisely with assigned lane/batch or standalone clearance. Proactively delegate parallel independent slices (disjoint implementation, independent visual review, or separate-worktree tasks) when appropriate: call `orchestrator_capabilities` once per thread before the first `delegate_task` (`isolation: "worktree"` for separate checkouts), or use allowed native subagents for same-checkout work.
- **`worker`** (when `needsConfirmation` is absent/false):
  1. Read the coordinator thread via `t3_thread_read` (`coordinatorId`) to learn active batches, worktrees, and open PRs.
  2. Send one concise steer via `t3_thread_send` (`threadId: coordinatorId`, `mode: "steer"`) stating: scope, candidate paths, linked PR (if any), and requested owner/batch action.
  3. Investigate read-only (read files, reproduce, inspect rendered UI/tests) while waiting for acknowledgment; do not wait indefinitely—if the coordinator becomes inactive or unresponsive, re-run election to verify/take over. Wait for clear ownership before making potentially overlapping edits.
  4. Avoid message loops: one registration steer and one coordinator acknowledgment suffice; message again only on material state changes (scope collision, PR ready, blocker, or handoff).

## Takeover and release

- **Absent owner (`needsConfirmation: true`):** Stay `worker` until you verify `coordinatorId`:
  1. Call `t3_thread_read` on `coordinatorId`.
  2. If readable and inactive (`completed`, `failed`, `cancelled`, `interrupted`, `waiting`, `idle`, `rolled_back`, etc.), append that thread's projected object (with its actual inactive `status`) to fresh paginated input and rerun `node scripts/coordinate.mjs` to replace it atomically. If still `running` and writable, remain `worker` and register normally.
  3. If `t3_thread_read` fails twice (confirmed unreachable), rerun `node scripts/coordinate.mjs` with `"confirmedGone": "<coordinatorId>"` added to fresh stdin JSON to take over atomically.
- **Coordinator release (`--release`):** Pipe the same projected stdin JSON into `node scripts/coordinate.mjs --release` (owner-only; returns `{ "released": true | false }`). Keep PR watches with the PR owner—**release the coordinator role separately before calling `watch_pull_request`** (since watching ends your turn), before settling, or when handing leadership to another running writable top-level thread. Re-elect when waking from the watch.

## Fallbacks and edge cases

- **No T3 tools or helper failure:** If `t3_thread_list` is unavailable (outside T3 Code and no ACP fallback) or `scripts/coordinate.mjs` fails, continue with single-thread delivery ([agent-delivery](../../../docs/journeys/agent-delivery.md)), check local `git status` and open PRs before editing, and note the fallback if concurrent work is present.
- **Stale or pre-skill threads:** Running top-level threads started before this skill will not register or release claims. Inspect them with `t3_thread_read`, treat their active paths and PRs as claimed peer work to avoid overlapping edits, and send one concise steer only if a real path or PR collision occurs.

## Guardrails

- Respect provider, model, and runtime-mode limits. Launch top-level threads (`t3_thread_launch` / `create_threads`) only when the user explicitly asks for one.
- Preserve explicit user ownership: when the user pins work to a specific thread, branch, worktree, or PR, honor that boundary.
- Cite threads by their verbatim T3 `link` in replies, keep real roster data and credentials out of payloads and logs, and preserve all existing repository verification and visual review gates.
