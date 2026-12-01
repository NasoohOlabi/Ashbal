# Verify website telemetry retirement

- Open an old Diagnostics bookmark as an Administrator in English and Arabic at 320 and 1280 pixels. Settings opens on Accounts, with Telegram still available and no horizontal overflow. The browser sends zero website telemetry requests. The synthetic cases are in `e2e/diagnostics.spec.ts`.
- Save and clear attendance across two signed-in browsers, including offline reload and reconnect. Confirm delivery to the student and zero telemetry uploads in `e2e/workspace-sync.spec.ts`. Use the Chromium project with a migrated disposable `TEST_RAILWAY_DATABASE_URL` and set `TEST_RUST_BROWSER_BINARY` to exercise the Rust runtime.
- Run `tests/rust-backend-parity.test.ts` with that disposable database and `TEST_RUST_SYNC_BINARY`. Confirm legacy clients get HTTP 400 for retired uploads and HTTP 404 for retired reads.
- For a Railway readback, verify the deployed commit and health, table absence, compressed content-hashed assets and unversioned HTML and worker cache headers. See [Website telemetry retirement](../../../../docs/website-diagnostics.md) for the migration and rollback sequence.
