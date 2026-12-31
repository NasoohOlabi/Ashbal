# Website telemetry retirement

Ashbal no longer collects website journeys, click or write outcomes, Core Web Vitals, browser errors, or session recordings. Old Diagnostics bookmarks open Settings.

Both backend implementations return HTTP 400 for same-origin uploads from older tabs so those clients discard their queued telemetry. The obsolete read routes return 404. Rust serves those responses directly in production, keeping the compatibility process asleep. Telegram conversation troubleshooting remains available in Administrator Settings.

After the new web deployment is healthy, apply [migration 022](../neon/022-retire-website-telemetry.sql) to remove `website_diagnostics` and `website_session_replay` from live PostgreSQL. Historical migrations 015–017 stay in sequence for existing installations. Full infrastructure backups can contain the retired tables until those backups expire. After restoring an older full archive, apply migration 022 before opening it to traffic.

A rollback to a build that still requires the diagnostics table needs the empty schema from migrations 015–017 before that build can pass health checks. A forward fix preserves the retired state.

[Automatic attendance sharing](local-network.md) reports only allow-listed numeric counters on authorized discovery polls. The Rust service writes bounded `peer_metrics_v1` records with staff or station role, network grouping and coordinator status. Reports exclude identifiers, addresses, signaling bodies, cards, exception text and attendance content. The server accepts at most 1 KiB of counters per request and limits logging to 60 reports per minute with a nonblocking 16-item queue.

## Page entry measurements

Authenticated staff with write access can post up to 512 bytes to `/api/points/usage`. The request uses the session cookie and the same `X-User-Id` header as the associated page entry. The body and the `page_usage_v1` log contain only twelve bounded counters. They exclude field values, account identifiers and replay. The app drops counters while offline and never queues them with saved work. Railway log retention applies. Use a single non-overlapping JSONL export and pipe it through `bun scripts/page-usage.ts`. Keep raw logs out of the repository.

Compare mean taps by control, repeat taps on the same target within 600 ms, end-field deletion keys, errors and active seconds for saved and unfinished entries. A five-second local heartbeat caps inactivity at 15 seconds and excludes hidden time. Selection groups are observational and may differ in task difficulty. Reports can be lost on exit or offline. Unfinished reports include page hides and do not establish abandonment.
