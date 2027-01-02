# Ashbal on Railway

Apply [migration 068](../neon/068-primary-phone.sql) after 067 on each targeted database before deploying the web service. Use private Railway SSH and `psql -X -1 -v ON_ERROR_STOP=1`. Back up first. Existing primary numbers stay in `whatsapp`. For blank primaries the migration selects the first nonblank student, mother, father, other or unspecified number, in that order. This can change sign-in eligibility, revoke sessions and invalidate messaging permissions. Check shared numbers before rollout. Keep the additive column and triggers on application rollback. Selective backup version 29 preserves unspecified numbers. Importing older backups applies the same fallback after validating the original snapshot.

Before deploying guardian access, apply [migration 067](../neon/067-guardian-access.sql) after 066 to each targeted database using `psql -X -1 -v ON_ERROR_STOP=1`. It creates an empty access table, a projection and triggers. No existing student account is linked by the migration. Verify the web health check and keep the schema on application rollback. Older builds cannot serve guardian sessions. Use a full private PostgreSQL backup to preserve guardian links across deployments. The selective transfer format omits them.

Before deploying incremental homework drafts, apply [migration 066](../neon/066-homework-drafts.sql) to the selected production database after 063 and 064 with `psql -X -1 -v ON_ERROR_STOP=1`. Retain the table and reminder date on rollback. The web service uses the existing push key and session subscriptions for a daily reminder starting at 21:00 Asia/Damascus.

Before deploying Fast mode, apply [migration 065](../neon/065-assistant-fast-mode.sql) to the selected project's PostgreSQL database with `psql -X -1 -v ON_ERROR_STOP=1`. Existing settings default to off. Deploy the web and Telegram services with Wait for CI. Keep the column on rollback.

### Direct message notifications

Apply [migration 063](../neon/063-direct-message-push.sql) on the intended project's private PostgreSQL service before enabling notifications. It adds browser subscriptions and a retry queue that coalesces alerts per device. It can run on the previous web build. On each web service that should send notifications, set the server-only `WEB_PUSH_VAPID_KEY` to a persistent base64url P-256 private key. Use a separate key for each site. Generate one with Node's `generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' }).d` and pipe it directly to the target Railway variable with `railway variable set --stdin --skip-deploys`. Keep the private key out of output and browser builds. Deploy the verified web build with **Wait for CI**.

The web process sends standards-based Web Push over HTTPS. Chrome, Firefox, Safari and Edge choose their own push service. Ashbal uses the site's HTTPS origin as its VAPID contact and needs no Firebase project or provider account. Browser subscriptions expire with the opt-in session or when the provider returns 404 or 410. They are omitted from selective backups. Keep the key across deployments. After key rotation, users enable notifications again.

Verify `/health` and the current Git SHA. On a synthetic recipient, enable **Message notifications** in Messages, close the app and send a direct message from an authorized synthetic sender. The alert opens the inbox. Disable alerts and repeat, then remove the synthetic fixtures. On iPhone and iPad test the installed Home Screen web app on iOS/iPadOS 16.4 or newer. To pause delivery, remove the variable on that service and redeploy. Keep the additive migration for rollback.

### Event lookup indexes

Before [migration 062](../neon/062-event-lookup-indexes.sql), check that `SELECT count(*) FROM public.events WHERE payload ->> 'kind' = 'reversal' AND octet_length(payload ->> 'targetId') > 36` returns zero. Investigate longer values before indexing. Valid targets are UUID strings, but oversized legacy keys can prevent a B-tree build.

Apply 062 after 061 through private Railway SSH with `psql -X -1 -v ON_ERROR_STOP=1` during low traffic. Both builds block event writes until commit. Then run `ANALYZE public.events`. Older web and Telegram images can keep both indexes. To undo only this migration, run `DROP INDEX IF EXISTS public.events_reversal_target_idx, public.events_memorization_points_idx`.

### WhatsApp worker

Apply `neon/059-whatsapp-pairing.sql` before updating either service for phone pairing. Keep phone numbers, QR images and pairing codes out of traces, screenshots and logs. A phone request is consumed once. Disconnect to cancel an outstanding attempt.

Apply `neon/058-whatsapp.sql` before deploying the web route. Use a private single-replica Railway service with `rust-whatsapp/Dockerfile`, a persistent volume writable by UID 10001 at `/data`, private `DATABASE_URL` and the exact Community title in `COMMUNITY_NAME`. Both the standalone WhatsApp worker and the production web service require Rust 1.95. The Telegram worker keeps its existing toolchain. Do not expose a port. Protect the volume as a linked device and restrict database and backup access. QR payloads are credentials. Keep traces and recording off during pairing.

The worker connects on demand. A Postgres advisory lock serializes workers and a persisted reservation spaces explicit Community reads by at least 60 seconds. Membership refresh is manual with a 12-hour cache. A failed operation backs off for three minutes. The limit excludes library handshake, session sync and acknowledgements. History sync and automatic presence are disabled. No outbound chat action is exposed. Unofficial clients still carry account risk. For rollback stop the worker, unlink the device on the phone and keep the additive table.

Railway replaces Neon hosting, managed Auth and Postgres. The web container serves React, Better Auth at `/api/auth`, the notebook API and Socket.IO on one HTTPS origin. The six application tables retain all role/assignment restrictions and store courses and student enrollments. See [courses](courses.md) for enrollment fields and attendance scope. Better Auth uses separate tables in the retained `neon_auth` schema; the name preserves queries without contacting Neon. Source filenames containing `neon` remain for compatibility.

## Deployment

For a new project or a rebrand, use the [masjid profile and onboarding guide](masjid-customization.md). Set the same build selector on web and Telegram. Verify a complete production target with `bun run verify:live -- --sha <merged-sha> --site <slug>`.

Use the [Ashbal project](https://railway.com/project/4976415b-44bb-4fe4-a0c3-2c20d8046c01) in the AppSuite workspace. The `ashbal` service in `production` deploys `main` from [NasoohOlabi/Ashbal](https://github.com/NasoohOlabi/Ashbal) with **Wait for CI**. The [public origin](https://youth.masjid-albouti.net/) serves the site, Better Auth and MCP OAuth. The web service uses the existing Postgres service and Auth signing secret. Bootstrap its first administrator using the private CLI below.

In `ashbal`'s Railway service settings, use `/health` with a 300-second timeout, 20 seconds of deployment overlap and 30 seconds from SIGTERM to SIGKILL. Railway waits for the replacement to pass readiness, then gives the previous deployment time to hand off traffic and the Rust server time to finish in-flight HTTP requests. Socket.IO clients reconnect when the previous instance closes. [Railway deployment teardown](https://docs.railway.com/deployments/deployment-teardown)

For a fresh database, apply the ordered `railway/*.sql` Auth migrations followed by the ordered `neon/*.sql` application migrations through Railway SSH. Keep PostgreSQL on the private network. Use the server-only reference `DATABASE_URL=${{Postgres.DATABASE_URL}}`, a random `BETTER_AUTH_SECRET` of at least 32 characters, `BETTER_AUTH_URL=https://youth.masjid-albouti.net` and `PORT=3000` on `ashbal`. Build from the root `Dockerfile` and configure `/health` on port 3000. SQL object names, verification record prefixes and Telegram diagnostic identifiers keep their existing values for backup compatibility.

To verify a release, match the successful Railway deployment's source commit to GitHub `main` and check `/health` and the affected behavior. The health endpoint bounds its database checks to five seconds and returns a non-cacheable `503` when PostgreSQL is unavailable or the required schema, including `public.student_flags`, is incomplete. GitHub deployment records are available with `gh api "repos/NasoohOlabi/Ashbal/deployments?sha=$sha"` when the Railway GitHub App reports them. Query `gh api "repos/NasoohOlabi/Ashbal/deployments/$deploymentId/statuses"` for the latest status. Run `npm run verify:release` before stable promotion. Nightly deployments remain disabled.

For direct management, use the AppSuite CLI login and pass `--project 4976415b-44bb-4fe4-a0c3-2c20d8046c01 --environment production` where supported. Confirm the project and workspace with `railway status --json`. The earlier Wartaq deployment, its data and the historical release notes below belong to the source project.

Before deploying roster accounts, apply `neon/046-roster-accounts.sql` over private production PostgreSQL with `psql -X --single-transaction --set ON_ERROR_STOP=1`. It creates identities for existing roster records, preserves existing sign-ins and role grants, and gives previously provisional instructors Teacher access. Migration 046 creates identities without passwords. Migration 048 supplies their eligible sign-in phones. Check aggregate counts of roster records with missing Auth identities and check `/health` after the matching web deployment. Keep the migration in place on an image rollback and retain both roster profile links. Use the current image for account administration after anyone changes roles, since older grant handlers can discard the alternate profile link.

Apply `neon/049-course-enrollment-groups.sql` after 048 through private Railway SSH with `psql -X --single-transaction --set ON_ERROR_STOP=1` before deploying the web image. It copies matching roster assignments into enrollments once. Keep the column on rollback. Version 26 backups include independent course groups.

Apply `neon/050-course-points-visibility.sql` after 049 through private Railway SSH with `psql -X --single-transaction --set ON_ERROR_STOP=1` before deploying the web image. Existing and new courses default to showing Points. Check `/health` after the web rollout and keep the column on image rollback. Selective backup version 27 preserves the preference. Older backups restore with Points enabled and cannot compare against a target with hidden course Points.

Apply `neon/048-roster-sign-in.sql` after 047 through private Railway SSH using `psql -X --single-transaction --set ON_ERROR_STOP=1` before the web rollout. Confirm zero missing roster identities (excluding the workbook event author), review aggregate counts of shared numbers and verify readiness. Existing explicit sign-ins take precedence during backfill. Changing a primary number replaces the sign-in phone for its current Student or Teacher role. Keep the migration on image rollback. Version 25 backups preserve which numbers follow the roster.

Before deploying additional student phones, apply `neon/047-student-contact-phones.sql` through private Railway SSH with `psql -X --single-transaction --set ON_ERROR_STOP=1`. The five nullable columns leave existing WhatsApp numbers untouched. Keep them on image rollback. Version 24 backups preserve the additional numbers and label. Older backups restore with empty fields and cannot compare against records with saved additional phones.

Apply [migration 052](../neon/052-shared-qr-stations.sql) after 051 through private Railway SSH with `psql -X --single-transaction --set ON_ERROR_STOP=1` before the web rollout. Check the nullable activation fields on qr_scan_sessions and scanned_by on qr_station_activity. Existing station links remain valid. Previously recorded activity has no inferred operator.

Apply [migration 051](../neon/051-roster-photos.sql) after 050 through private Railway SSH with `psql -X --single-transaction --set ON_ERROR_STOP=1` before the web rollout. Check that `roster_photo` is nullable on both students and teachers. The migration keeps photo and QR changes independent of student edit revisions. Keep the columns and trigger function on image rollback. Selective backup version 28 preserves roster photos. Earlier backups restore without photos and cannot compare against records with saved photos. Keep backups private.

### Site assistant and direct messages

Before deploying the homework web build, apply [064 homework](../neon/064-homework.sql) to the explicitly selected site's private PostgreSQL database with `psql -X -1 -v ON_ERROR_STOP=1`. Rehearse on an isolated database and retain 064 when rolling back the image. Existing courses receive no assignments. Full private PostgreSQL backups preserve homework reports and decisions. Selective notebook exports contain no homework records.

After 052, apply [053 chats](../neon/053-assistant-chats.sql), [054 quality](../neon/054-assistant-quality.sql), [055 models](../neon/055-assistant-model.sql), [056 direct messages](../neon/056-direct-messaging.sql) and [057 cache counts](../neon/057-assistant-cache.sql) in order on Ashbal Postgres through private Railway SSH, using `psql -X -1 -v ON_ERROR_STOP=1`. Rehearse twice on an isolated database. The web service checks these tables at startup and on health checks. Keep one web replica for pending approvals.

Follow [provider controls](assistant.md#configuration-and-recovery) for each service. Configure OpenAI on both services for planning with fixed cues and temporary references only. Use `ASHBAL_AGENT_PROVIDER=none` to turn inference off on either service. Keep the existing Telegram bot, login, volume, worker secret and separate provider configuration. Both services must deploy the same verified main revision with Wait for CI. Verify health, deny anonymous assistant, chat, feedback, settings, direct and worker requests and check the [review preflight](assistant-quality.md) with `--check-live`. Do not send Telegram messages. The two-day review uses the website metadata view alone. It does not depend on Telegram deployment logs.

On rollback keep all four migrations and the Telegram volume. Older images ignore the assistant and messaging tables. Pause scheduled collection during extended rollback and ensure seven-day metadata expiry continues if the web cleanup task is offline. Full infrastructure backups are private. Selective notebook transfers omit chats, direct messages, feedback, model settings and usage. Never restore private conversations into tests.

### Changing the public origin

The canonical web origin is `https://youth.masjid-albouti.net` on `ashbal`. During the transition, redirect only `/` on `ashbal.up.railway.app`, `ashbal.masjid-albouti.net` and the duplicate `albouti` service's `albouti.up.railway.app` with a 301 preserving the query string. Leave API and Socket.IO paths available for old notebooks to finish syncing. Before December 20, 2026, check **My changes** on each old installation, wait for edits to sync, then sign in and reinstall from the new address. Offline edits stay on their original origin.

Keep Telegram's callback on the worker domain. Set its `ASHBAL_ORIGIN`, both PWA related application IDs and external OAuth/MCP resources to the canonical web origin. Reconnect clients whose grants are bound to an old resource. Before retiring the duplicate, check traffic and variable references, verify Telegram and discovery on the canonical site, and preserve `ashbal`, which owns the shared secrets.

### Historical deployment and upgrades

Apply [migration 045](../neon/045-server-edit-revisions.sql) after 044 through private production PostgreSQL with `psql --single-transaction --set ON_ERROR_STOP=1`. It replaces the existing edit trigger function without rewriting rows. Check that the function uses the supplied timestamp only for legacy SQL callers and still records `edit_xid`. It is compatible with the preceding web image.

Apply [migration 044](../neon/044-desktop-checkin-receipts.sql) through private production PostgreSQL with `psql --single-transaction --set ON_ERROR_STOP=1` before deploying desktop check-in sync. It adds receipts for retrying the original outcome and identifying the desktop marks an account can undo. Keep the receipts table and attendance ledger on rollback. Full private PostgreSQL backups preserve the receipts. Selective notebook transfers preserve the marks and omit the receipts.

Apply [migration 043](../neon/043-trusted-qr-stations.sql) after 041 through private production PostgreSQL with `psql --single-transaction --set ON_ERROR_STOP=1` before deploying station auto-approval. Existing stations start in manual review. Readiness checks both new columns. Keep the migration, station activity and attendance ledger on rollback. A full private database backup preserves the settings. Selective notebook transfers omit station configuration and activity.

Apply `neon/042-student-trash.sql` after 041 through private production PostgreSQL with `psql --single-transaction --set ON_ERROR_STOP=1` before deploying student trash. Confirm that `public.students.deleted_at` is present and health passes after deployment. Keep the migration and deleted rows on rollback. Older images can display deleted rows in their inactive register. Selective backup version 21 retains deletion timestamps. Older backups can restore into a migrated empty target, and comparison rejects older backups when deleted records are present.

Apply `neon/041-qr-station-review.sql` after 040 through private production PostgreSQL with `psql --single-transaction --set ON_ERROR_STOP=1`. The current web image requires the review schema. Keep 041 and the saved review records during rollback. Images from before 041 can write Present directly from a station scan. Pause self-checkout before deploying such an image and leave it off until the review workflow is restored.

Apply `neon/040-qr-station-links.sql` through private production PostgreSQL with `psql --single-transaction --set ON_ERROR_STOP=1` before merging the reusable station release. The web readiness check requires the link columns and `public.qr_station_activity`. Full private PostgreSQL backups preserve station history. Selective notebook transfers omit station credentials and activity. End restored stations before accepting station traffic from a full archive.

Keep migration 040 and the station cleanup guard when reverting this feature. If a rollback must use an image from before 040, pause the persistent stations and temporarily set their `expires_at` to `'infinity'::timestamptz` over the private connection. Older images prune expired station rows during creation. Once the current runtime is back, expire the temporary windows so enabling a station starts a fresh window. Rotating the server signing secret also invalidates existing station URLs. Staff can open **Station link** to retrieve the regenerated URL.

Apply `neon/039-global-default-course.sql` through private production PostgreSQL with `psql --single-transaction --set ON_ERROR_STOP=1` before deploying the global course default. The migration starts with no global choice and can remain in place on rollback. A full PostgreSQL backup preserves the choice. After a selective notebook restore, set it again in **Settings → Courses**.

Apply `neon/038-named-qr-stations.sql` through private production PostgreSQL with `psql --single-transaction --set ON_ERROR_STOP=1` before deploying multiple QR stations. Verify the added columns on `public.qr_scan_sessions`. They can stay in place during an application rollback. End mounted stations before a rollback if their paused state must remain enforced by the older image.

Apply `neon/037-student-flags.sql` through private production PostgreSQL with `psql --single-transaction --set ON_ERROR_STOP=1` before deploying student flags. Verify `public.student_flags` exists. The additive table can stay in place during an application rollback. Selective backup version 20 retains flags. Older backups can restore into a migrated empty target, and comparison rejects older backups when the target contains flags.

Apply `neon/036-student-search-votes.sql` through private production PostgreSQL with `psql --single-transaction --set ON_ERROR_STOP=1` before deploying shared student search. Verify `public.student_search_votes` exists. The table keeps at most one recent choice per staff account and query. The existing app can run with the additive table during rollout or rollback. The selective transfer excludes this derived data.

Apply `neon/035-student-father-name.sql` through private PostgreSQL before deploying student-name disambiguation. It adds a nullable father's name to existing student profiles and supports application-level matching. Selective backup version 19 preserves the field. Earlier backups can restore into an empty migrated target, and comparison rejects older backups when the database contains a father's name. An application rollback can leave the additive migration in place.

Apply `neon/069-normalized-student-names.sql` before deploying the Arabic name matcher. It backfills and indexes generated display and split name keys. PostgreSQL recomputes them on writes and restores from the original name fields. Existing records and attendance retain their IDs and content.

Apply `neon/031-course-enrollment-mode.sql` before deploying course enrollment modes. Existing courses default to manual enrollment. Selective backup version 17 preserves the mode and rejects a comparison with older backups when the database contains an automatic course. Older backups can still restore to an empty migrated database, where their courses are manual.

Apply `neon/030-course-material-receipts.sql` before deploying dated course materials. It adds two nullable enrollment date columns and keeps existing handbook flags available to legacy clients. Selective backup version 16 preserves both dates. Earlier backups can restore into an empty migrated target. Comparison rejects earlier backups when the target contains receipts.

Before deploying workspace sync, apply `neon/019-workspace-invalidation.sql` and `neon/020-grade-sync-receipts.sql` to the application database using the private Railway connection and a single transaction with psql's ON_ERROR_STOP. The web service needs one additional PostgreSQL connection per instance for LISTEN. Full database backups and selective backup version 14 preserve grade receipts, so a retry after restore retains its identity. Older selective backups can restore into a migrated empty target. Comparison rejects a target with receipts if the backup predates version 14. Check the six enabled domain triggers and verify an authenticated client can reconnect through the public Socket.IO path.

Before deploying stale-write rejection, apply `neon/021-edit-versions.sql` using the same private connection and transaction. It adds nullable edit versions without rewriting existing values. Verify that all three version triggers are enabled and `/health` passes after deployment. Selective backup version 15 preserves edit times and operation IDs. Older backups can restore into a migrated empty target, and comparison rejects a target with edit versions that the backup cannot represent. Preserve these versions on rollback and restore. See [stale edits](stale-writes.md).

Standard releases use the existing GitHub connection and deployment records. This path works across checkouts with GitHub access. If post-merge CI fails, rerun the failed check for that SHA and check Railway's deployment status separately. Railway can leave a skipped deployment inactive after CI passes on retry. When the failure has a repository fix, merge it through a new PR so the resulting `main` commit triggers a new guarded deployment. With existing AppSuite access, Railway can also deploy the already verified commit directly.

During the v0.1.0 development release, all changes deploy from `main`. The [Telegram worker](telegram.md) deploys separately from the web service.

`Dockerfile` builds the React assets, and the Rust web executable. The final image contains the executable and web assets. Its allowlisted context excludes private inputs and Git history. Configure Docker builds, health path `/health`, and port 3000 on the Railway service. Health verifies database tables. Set server-only `DATABASE_URL` to the private Railway Postgres connection, `BETTER_AUTH_SECRET` to a random value of at least 32 characters, `BETTER_AUTH_URL` to the public HTTPS origin, and `PORT=3000`. No browser endpoint variables are needed. Deploy verified `main` only. Legacy Pages publishing is retired.

### Web runtime and rollback

The local Docker image serves assets, readiness, Socket.IO, browser authentication, notebook reads and writes, and account administration in Rust. The same executable serves OAuth discovery, authorization, token operations, MCP and the private Telegram APIs. The PostgreSQL schema, public origin and session format stay compatible.

The web process reuses the most recently returned connection in its five-slot pool. Every 15 seconds it retires available connections last checked out at least two minutes ago. New requests can reopen them. The workspace listener stays connected independently. The Debian image also limits glibc arenas and returns free heap pages between bursts. Compare web and Postgres memory separately after warm traffic and after idle time. Allow for password verification and QR export peaks. These settings ship in the image and require no Railway variable or migration.

Record the successful production web deployment ID before switching. Apply `neon/023-compact-attendance.sql` and `neon/024-ledger-invalidation.sql` on the private database in one transaction before switching. The current deployment still sees the original attendance JSON during the rollout. Verify the new deployed SHA, removal of the prior web deployment, the homepage, `/health`, the anonymous session and OAuth resource metadata. Then apply `neon/025-enable-attendance-packing.sql` in a separate transaction and recheck health. Run the full migration set directly on disposable or empty databases.

Before rolling back to an image from before migration 023, drop the `wartaq_pack_event` trigger and unpack the packed rows in a single transaction. Use `UPDATE events SET payload = wartaq_event_payload(payload, payload_packed, student_id, enrollment_id), payload_packed = false WHERE payload_packed`. The current image can read either layout while this runs. Use Railway's rollback action once this transaction commits, then check health and the deployed SHA. Preserve the database, signing secrets and Telegram volume.

Apply the ordered `railway/*.sql` authentication migrations, then ordered `neon/*.sql` application migrations to the new database. These are repeatable; preserve the Neon source data and record any access pause separately. Run `npm run verify:release` before stable promotion. The service's main deployment trigger has **Wait for CI** enabled.

Apply `neon/022-retire-website-telemetry.sql` over the private PostgreSQL connection after the exact web deployment with retired website telemetry passes `/health`. Use `psql` with `ON_ERROR_STOP=1` and a single transaction. Verify that both retired tables are absent and `/health` still passes. Reapply migration 022 after restoring an older full archive. [Website telemetry retirement](website-diagnostics.md) covers compatibility and rollback.

Apply `neon/018-telegram-conversations.sql` using the same private migration procedure before deploying Telegram conversation diagnostics. The health check verifies the table. Use the existing shared `TELEGRAM_WORKER_SECRET` for ingestion, and keep full infrastructure backups containing conversations private. The selective notebook transfer omits the three-day transcript table.

Apply `railway/002-mcp-oauth.sql` before deploying the [MCP endpoint](mcp.md). Run the file with `psql` using `ON_ERROR_STOP=1` and a single transaction through the private Railway database network. The migration creates only Better Auth provider tables in `neon_auth`. `/health` checks that those tables exist. The same `BETTER_AUTH_URL` determines the public OAuth issuer and MCP resource. Clients must reconnect after an origin change or a restore that omits OAuth and session data.

The separate-name student editor requires `neon/004-student-names.sql` before deploying its API/UI. The migration adds nullable `first_name` and `last_name` columns without guessing how existing full names should split. Version 3 backups retain name parts, courses, enrollment levels/scores and attendance enrollment references in dependency order. Version 1 (original schema) and version 2 (name parts only) remain supported; legacy comparisons refuse to hide courses in the target. Partial schemas fail closed. Keep the protected original recovery snapshots unchanged.

The searchable course-membership workflow additionally requires `neon/005-active-enrollments.sql` before deployment. It adds `course_enrollments.active` with an existing-row default of true; the health check requires this column. Membership switches preserve the enrollment ID, attendance and scores. Version 4 backups preserve active/inactive membership; versions 1–3 still import into a compatible empty target. Legacy comparisons refuse to hide inactive target enrollments, and partial membership schemas fail closed.

For authenticated development with hot reload and a disposable database, use the [local Compose stack](../README.md#run-it-locally). To exercise the production image locally, build the root Dockerfile and supply a disposable database, a local Auth signing secret and the same origin through which you open the image.

## Rolling back the browser storage upgrade

After shipping version 3 of `halaqa-offline-attendance`, keep a version 3 browser in every rollback, including on devices with no known staff activity. An unmodified version 2 bundle fails to open a migrated database with `VersionError`. On devices still waiting to upgrade, that older code can read a former writer's records by login ID alone. Do not redeploy the old all-in-one image, lower the IndexedDB version, copy work to a login-only key or clear site data.

The tested compatibility build starts with the browser from `03d941c5`. Prepare a separate rollback candidate and carry these changes from the migration release into that source.

1. Use the release's `package.json` and `bun.lock` with Bun 1.4.5. Retain `src/offlineAccess.ts`, `src/offlineQueueOwner.ts`, `src/offlineDatabase.ts`, `src/notebookSnapshot.worker.ts`, `src/offlineAttendanceStore.ts`, `src/offlineAttendanceSync.ts` and `src/OfflineAttendance.tsx` from the migration.
2. In `src/useLedger.ts`, import `prepareOfflineQueues` from `./offlineDatabase`, await it before replacing the notebook grant, then recheck `isCurrent()` before calling `authorizeLocalGrant`. In `src/NeonAuth.tsx` keep the migration's preparation, cancellation checks, online student fallback and bilingual blocked-storage recovery. Keep the storage listener and its `unchangedGrantNotice` import from the release's `src/offlineAccess.ts`. Use the old `getAccount(userId)` signature and omit the new `isStaleAccountRead` import and catch guard when using the previous query engine.
3. Run `bun install --frozen-lockfile` and `bun run build` for the intended site. Package the complete resulting `dist` including its matching worker with the rollback server. Check the target project and site before publishing. Use the usual release gates, Railway **Wait for CI** and exact-SHA live verification.
4. Rehearse on disposable synthetic data at one origin. Save a mark offline in the previous release, upgrade, and verify one receipt with its original ID. Clear that mark offline, load the compatibility build under the same writer and verify the correction references the first ID and is received once. Inspect both queue stores for login-only copies. Switch writers under one login to verify isolation. Rehearse a blocked upgrade and a student sign-in with the [browser tests](../e2e/role-replica.spec.ts).

If an old tab blocks the upgrade, close it and use **Reload**. When the original writer is unclear, the [migration](sync-design.md#upgrade-and-rollback) retains unassigned work in the browser. Preserve the device and escalate for authorized reconciliation. There is no automatic reassignment or recovery from a server backup for a never-sent edit.

## Transfer and recovery

On 2026-11-19, the AppSuite rebuild restored a complete PostgreSQL archive into an empty database over authenticated Railway SSH. It preserved Auth data, the signing secret and the public origin. The AppSuite Postgres service uses a new database password and a private connection. Railway scheduled the old project for deletion after the restored data and original URL passed live checks. The protected PostgreSQL archive is the recovery point for this rebuild. The selective transfer CLI below still applies to the original Neon migration.

Course closure requires `neon/006-closed-courses.sql` before deployment. Existing courses default open; version 5 backups preserve status. Older backups import courses as open and comparison refuses to hide closed target courses.

The pushed code backup is `backup/neon-current-2026-11-15` at `77cedae`. The data snapshot is separate: it contains personal roster and password hashes. Keep it in ignored `.local`, restrict its Windows ACL and retain a protected external copy. Git ignore does not encrypt a file.

The private transfer CLI uses source `DATABASE_URL_UNPOOLED` for export and destination `MIGRATION_TARGET_DATABASE_URL` for import/compare:

```powershell
node --import tsx scripts/railway-transfer.ts export .local/neon-backup.json
node --import tsx scripts/railway-transfer.ts import .local/neon-backup.json
node --import tsx scripts/railway-transfer.ts compare .local/neon-backup.json
```

Event sequences are exported as decimal strings to retain PostgreSQL bigint precision. The importer accepts older numeric sequences in the JavaScript safe-integer range and rejects ambiguous values. It locks the destination tables before checking that they are empty.

Export takes a consistent read-only snapshot and refuses unsupported credentials and banned identities. It flushes a private sibling file before publishing the finished backup without overwriting an existing destination. Use a private local filesystem that supports hard links. An interrupted export may leave a `.partial` file next to the destination. Protect it like any other backup and remove it once the export process has stopped.

Import requires an empty migrated destination. The transferred rows and next event sequence commit together. The CLI reports verification only after commit. Hash comparisons include original credential hashes. Sessions, signing keys, OAuth/SMTP configuration and organization tables are excluded. Users sign in again at the new origin. Administrators can reset another credential user's password in Settings without SMTP. Reset invalidates that user's sessions.

Version 23 preserves both roster profile links, generated account state, passwordless credentials and teacher contact and archive fields. Import of an older backup verifies the original rows before backfilling roster accounts in the same transaction. Compare the resulting state using a new version 23 export.

Version 22 preserves course-owned roster groups, their teacher and student links, and exact decimal enrollment scores. Earlier formats remain readable. Restoring one to a grouped schema uses its original teacher assignments to build fallback groups under **Imported roster**. A separate comparison with a legacy backup rejects a database that contains groups the file cannot represent. Use a private full PostgreSQL archive for data outside the selective format.

Take a final snapshot after stopping old-host writes and compare the destination before cutover. At the 2026-11-15 cutover, the source snapshot still exactly matched the copied data. The one active source application grant was then set inactive, preventing old Pages/installed clients from writing to a separate database. The original grant is retained privately in `.local/neon-cutover-original-grants.json` and the original backup; Railway retains its active Administrator grant. The source data and Neon services remain for recovery. Once Railway accepts writes, returning to Neon requires reconciling new events before restoring those original grants; a hosting rollback alone cannot transfer database writes. Never overwrite a nonempty destination.

## Observed publication

PR #31 passed required Verify, CodeQL and security checks, then merged to main `e9408cd`. Railway Docker deployment `08b82682-730b-4d8c-b6be-738c49042e96` built successfully and passed `/health`. The original public hostname served that deployment. Real synthetic signup, secure HttpOnly cookies, unapproved denial, forged-identity and foreign-origin rejection, teacher assignment scope, phone sign-in, attendance/note appends, Postgres readback, reload, Arabic layout and signout passed. All synthetic rows were cleaned; target rows/hashes again matched the original private snapshot. Browser traffic stayed on the Railway origin. Sanitized JSON and a synthetic phone screenshot remain ignored under `.artifacts/verification/railway-live*`.

The first live browser attempt hit a known Bun/Windows launch stall; Node completed the browser run. A subsequent test incorrectly reloaded when matching the note still in its input, before the network save finished. Waiting for the actual successful POST and database count resolved that verification error; no application change was needed. This proves the new account path and migrated hash compatibility, not an interactive sign-in with the owner's existing password. Native installation on a physical device remains unverified.

## Administration and verification

The existing private-input `scripts/neon-admin.ts` works against Railway when `DATABASE_URL_UNPOOLED` explicitly points there; its historical name does not select a provider. Use the private-input examples below. Signup grants no role. Seven inactive provisional teacher placeholders need identity reconciliation before approval.

The temporary public Postgres TCP proxy and migration SSH key were removed after cutover; production uses private Railway networking. For local owner administration, establish temporary Railway database access, retrieve its CA through an authenticated provider channel, and explicitly target that connection. Remove temporary access afterward. Generated migration connection files and the disposable test database were also removed; retained private data snapshots and the original-grant manifest remain protected locally.

`TEST_RAILWAY_DATABASE_URL` enables the real-session integration test against a migrated disposable database. It creates synthetic identities/application fixtures and cleans them up. The desktop/mobile suite uses synthetic HTTP boundaries and does not prove provider behavior. Live proof must cover actual-origin login/reload/signout, database persistence and denied access. Disable traces and keep real account/roster information out of screenshots and reports.

## Private CLI inputs

For the original three-workbook import and repeatable local resets, see [Seed Ashbal from the consolidated workbooks](workbook-seed.md).

Apply `neon/013-invitations.sql` before deploying account invitations. Version 12 backups retain the original invitation fields, including request IDs, historical usernames, contact phones, dates of birth and setup status. Earlier backups can restore to an empty migrated database. Legacy comparisons reject invitation data that the older format cannot represent. Protect these backups as private personal and credential data.

Apply `neon/014-verified-phone.sql` before deploying phone sign-in, using `psql` with `ON_ERROR_STOP=1` and a single transaction over the private Railway connection. Migration 048 also populates this unique column from primary roster numbers. Version 13 backups preserve the verified phone. Older backups can restore into a migrated empty target, and comparison rejects a target containing verified phones if the backup format cannot represent them.

Set `DATABASE_URL_UNPOOLED` to the intended Railway database. After migrating the schema, create the first administrator with `account bootstrap` and an ignored private JSON file containing `name`, `phone`, `phoneConfirmed: true` and a strong `password`. The command creates the identity, credential and role together.

To migrate or recover an existing account, use `account phone` with an ignored private JSON file containing `authUserId`, `phone` and `phoneConfirmed: true`. For an unmigrated account, the command also accepts its former `email` in place of `authUserId`. An array of mappings applies in one transaction. The command preserves the account, password and role, replaces its former identifiers with an internal Auth address, and signs out existing sessions when the phone changes. Confirm ownership before using a real number. Keep private inputs out of Git.

```powershell
npm run db:migrate
npm run neon:admin account bootstrap .local/administrator.json
npm run neon:admin account phone .local/account-phone.json
npm run neon:admin account grant .local/account-role.json
npm run neon:admin account disable <auth-user-id>
npm run neon:admin teacher grant .local/teacher.json
npm run neon:admin students upsert .local/students.json
npm run neon:admin teacher disable <teacher-uuid>
```

A Teacher input contains `id`, an existing `authUserId`, `name`, and optional ISO `expiresAt`. Existing Teacher accounts use the role's standard permissions regardless of the stored legacy access mode. A Student grant uses `role: "student"`, an `authUserId`, an existing `studentId`, and optional `expiresAt`. A roster input is an array of objects with `id`, `teacherId`, `name`, `group`, and `active`. Preserve stable IDs and keep real identities and records in private files. The browser Settings screen manages other accounts and roster assignments. The acting Administrator manages their own contact details from Profile settings and their sign-in phone through the private CLI.

Roster upserts accept optional `fatherName`. Omit it to preserve the saved value or use null to clear it. If an upsert reports an active name match, the father's names match or one is missing. Review the indicated input row and the existing register. Set `allowDuplicate: true` on that input row to confirm a separate record. The command reports inactive matches after saving.

Apply `neon/007-student-profiles-handbooks.sql` before deploying this version. Version 6 backups preserve optional student profile fields and each enrollment handbook flag. Older backups restore blank profiles and false handbook flags; comparisons reject targets containing values older backups cannot represent. Private roster imports accept optional `whatsapp`, `location` and numeric `birthYear`; omitted fields are preserved. Null clears any profile field, and blank text clears WhatsApp or location. Test on a disposable database first.

Migration 008 adds per-course grading thresholds (attendance 70%, practical 80, theory 80 by default). Version 7 transfers preserve them; older backups restore defaults and cannot compare against non-default target thresholds.

Apply `neon/009-unassigned-students.sql` before deploying unassigned-student support. It permits `students.teacher_id` to be null while retaining its foreign key. The full administrator register retains historical students without assignments; Teacher access still requires an active assigned student. Private roster inputs accept `teacherId: null`. Version 8 backups preserve unassigned students, require a compatible target and retain versions 1–7 for legacy recovery; legacy comparisons reject a target containing unassigned students. Profile edits can retain an existing provisional or inactive assignment, while a new assignment requires an approved active Teacher.

Apply `neon/010-enrollment-notes.sql` before deploying enrollment notes. Version 9 transfers preserve notes; older backups restore empty notes and comparison rejects targets with nonempty notes.

Apply `neon/011-grade-decisions.sql` before deploying grade overrides. Version 10 backups retain the decision history; legacy backups cannot compare with a target containing decisions. Verify migration and backup/restore on a disposable database first.

Apply `neon/012-enrollment-teacher.sql` before deploying course teacher assignments. Version 11 backups preserve the nullable enrollment teacher. Earlier backups restore without course teacher assignments and comparison rejects targets containing them.

After migration 012, a validated private historical enrollment plan can populate course teacher assignments without changing the roster or other enrollment fields. The command requires each existing enrollment and roster assignment to match the plan and rejects a conflicting course teacher. It updates only blank assignments; reruns are idempotent. Set `DATABASE_URL_UNPOOLED` privately, run a dry run first, then apply the same validated plan. The dry run rolls back its transaction. Keep the plan, workbook and credentials outside Git; the importer does not create enrollments or infer teachers for blank workbook cells.

For the historical workbook, prepare a new private plan by checking its student and teacher cells against the original import plan and its private pre-import roster snapshot. This requires Python with `openpyxl` installed. The output path must not already exist. The adapter rejects unmatched or duplicate students and ambiguous or unmatched teachers; blank teacher cells are skipped.

```powershell
python scripts/prepare-enrollment-teachers.py <workbook.xlsx> <historical-plan.json> <before-import.json> <validated-plan.json>
node --import tsx scripts/import-enrollment-teachers.ts dry-run <validated-plan.json>
node --import tsx scripts/import-enrollment-teachers.ts apply <validated-plan.json>
```

### Google Contacts (optional)

Store the desktop OAuth client JSON in `GOOGLE_CONTACTS_CLIENT_JSON` on the production `ashbal` service only. Supply it via Railway CLI stdin. Never use a Vite variable. From a trusted checkout with the variable in the environment, run `node scripts/google-contacts-client.mjs` with Node 24.2 or newer to validate it offline. This helper is for maintenance scripts and is outside the runtime image. The web service requires no Google credentials to start.

The client identifies the application. Access to contacts still requires user consent and verification of the selected Google account. No user tokens are stored by this helper.

For the initial Al-Bouti connection, enable People API on the OAuth project and run `node scripts/connect-google-contacts.mjs` on a trusted workstation with Railway CLI access. On Windows with the npm shim, set `RAILWAY_CLI` to the absolute path of the installed Railway executable. Open the local consent link on that computer and choose the shared mosque account. This connects the chosen account for all authorized administrators. The helper checks the production target, refuses to replace an existing grant, and sets `GOOGLE_CONTACTS_EMAIL` and `GOOGLE_CONTACTS_REFRESH_TOKEN` through stdin. The web service checks the verified Google email before creating each contact. Remove the refresh token and revoke the grant to disconnect. Never paste the callback URL or token into chat.

### Sayyid Al Kawnain

The independent [workspace 2 project](https://railway.com/project/14d94e41-bf94-4b23-8f5f-4b2e99b7a429) uses the root Dockerfile with `ASHBAL_SITE=sayyid-alkawnain`. Set `BETTER_AUTH_URL` to https://sayyid-alkawnain.up.railway.app and use the project's own private Postgres and signing secret. Leave the site selector unset for Al-Bouti. Set the same selector on `kawnain-telegram`. The builds consume the selected public profile directly.

Apply migrations to each database before rolling out dependent code. Verify each origin independently with `bun run verify:live -- --sha <sha> --site sayyid-alkawnain` for the second site.

Apply [migration 070](../neon/070-parent-course-visibility.sql) before deploying parent course visibility. Existing courses remain visible. Keep the column on rollback. Older servers expose hidden courses to parents, so restrict guardian access before reverting the web server if any courses are hidden.

Apply [migration 071](../neon/071-contact-admin.sql) after 070 on each deployment's own database before the web rollout. Even sites with browser notifications disabled need the subscription table from [063](../neon/063-direct-message-push.sql). The health check requires the review views, conversation tables and contact notification columns. Keep the additive schema on rollback. A web version predating 071 allows direct family assistant answers. Preserve the staff-only assistant checks when reverting or disable the assistant routes before rolling back. Contact history and staff decisions stay in the site database. Roster transfer files exclude them.
