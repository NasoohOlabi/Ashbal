# Sync verification matrix

Use synthetic identities and independent browser contexts. Test through the same read, subscribe, queue and replay interfaces as production. Use a disposable migrated Postgres for transaction and session checks. A synthetic HTTP fixture is sufficient for deterministic browser timing and storage failures. Record which layer actually ran.

| Scenario                         | Observable result                                                                                                                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Warm and cold launch             | A first visit requires authorized bootstrap. On a prepared device, with the next data GET deliberately held, an existing record is already visible.                                         |
| Shell restart                    | After one successful online visit, load a saved app URL with the browser offline. Its code, translations and role-specific data render.                                                     |
| Durable write                    | Save attendance and a note offline, close the page, reopen and inspect pending data. Release the network and observe one accepted effect per ID.                                            |
| Lost acknowledgement             | Commit a mutation, drop the response and replay it. Compare final server history, not only a toast or queue length.                                                                         |
| Collision                        | Two devices change the same effective mark to different values. Show the user's proposed value and server value. Choosing either survives reload. Identical edits converge silently.        |
| Concurrent refresh               | Block the first read, deliver multiple hints, finish it and assert exactly one trailing read. A disposed account cannot apply its late response.                                            |
| Two live devices                 | Authenticate independent Socket.IO clients, change a database record, assert the waiting UI updates without focus, manual reload or polling. Roll back a transaction and observe no change. |
| Listener and client interruption | Disconnect either side, commit multiple changes and recover. A complete authorized view includes the missed changes.                                                                        |
| Access boundary                  | Seed different teacher and student records. Inspect persisted student projection, account switch, explicit sign-out, confirmed denial, role downgrade and known expiry.                     |
| Storage failure                  | Reject a durable write. The UI retains the input and exposes failure. A failed cache update still allows a valid online read.                                                               |
| Layout and local speed           | Run Arabic and English, phone and desktop. Notices remain readable and operable. Navigate/filter cached screens with the data request stalled.                                              |
| Release                          | Run format, lint, typecheck, unit and browser suites, real database integration, artifact and dependency security checks. Confirm Railway health and deployment identity separately.        |

The slow post-write read scenarios hold the notebook snapshot after an accepted attendance tap or course teacher assignment. A second edit reaches the server before the read returns. Both marks survive reload. Two edits to the same assignment reach the server in submission order and the last one survives reload.

For rollback preserve existing receipt and ledger filters, IndexedDB pending IDs and all user work. Database notification triggers are additive. An old application simply ignores notifications. Avoid clearing client storage to resolve delivery problems.

## Reproducing the checks

The [installed notebook regression](../e2e/pwa.spec.ts) serves synthetic records from the same loopback origin as the built app. It fails the first read, recovers in place and closes the tab as soon as attendance becomes editable. It then drops sockets while the browser still reports online. The first restart must restore the list and the second must preserve a pending attendance mark. Reconnect must result in one upload, one event and the same selected mark after reload. This path also runs on WebKit and Firefox without intercepting service worker requests.

Run `bun x --no-install playwright install chromium firefox webkit` once, then `bun run verify:recovery` for the six isolated desktop and touch checks. Use `bun run verify:recovery --project=webkit-phone` to focus on one. The Firefox touch check uses a phone-sized viewport with touch input. The [recovery configuration](../playwright.recovery.config.ts) reuses the same HTTP fixture and assertions as the regular suite.

The [startup regressions](../e2e/startup-recovery.spec.ts) also exercise individual pages of a large notebook. With Data Saver on, move directly from the register to a summary and then through five attendance dates. Check the four recent sessions, independent summary and register, recovery for the evicted date, and atomic replacement by the full notebook. Accept a pending mark, fail the next read and check the saved session and summary again after a restart.

The [offline browser benchmark](../scripts/performance/README.md#offline-user-journeys) runs against the production Rust image and a disposable database. It checks cold offline entry, a connected but stalled API, and local saves through offline restart and independent server readback. Its per-case timings and failures show where the UI still depends on a response.

Run `bun run verify:offline` for the desktop and phone Playwright regression suite. It uses the built service worker and disconnects Chromium after preparing the appropriate signed-in or public session. Shared cases exercise the same workflow in both configurations. The offline-only cases assert recovery and the visible behavior of features that need a connection. Local writes check the pending UI and saved data, with restart or delivery checks where the workflow calls for them.

`bun run verify:offline:coverage` audits each regular Playwright case and generates `.artifacts/offline-coverage.md`. A new case needs a shared `@offline` check or an entry in [the coverage map](offline-coverage.json) linking its relevant offline behavior to executable checks. The map also identifies applicable production benchmark scenarios. CI runs both browser configurations and retains their reports. Native devices and live providers have separate verification.

Run `npm run verify:release` with the repository Node.js version. To exercise real database delivery, point `TEST_RAILWAY_DATABASE_URL` at a **disposable** Postgres with the Railway and notebook migrations applied. CI creates fresh databases and performs these migrations before testing.

- `npm test -- tests/sync-transport.test.ts tests/grade-sync.test.ts` exercises actual socket transports, SQL transactions, listener recovery and grade receipts.
- `npm run build` followed by `npm exec -- playwright test e2e/workspace-sync.spec.ts --project=chromium` starts the local Node.js server, signs in separate synthetic users in isolated browser contexts, takes one offline, saves, reloads, reconnects, and checks the student UI and database count. It also holds a student GET open while verifying that saved data renders.
- `npm run verify:ui` exercises scoped storage, field conflicts, failure and retry, pending records, warm launches and English/Arabic layouts through normal screens. These synthetic HTTP cases complement the real server test. Physical browser storage eviction and installed-app behavior require separate device testing.
