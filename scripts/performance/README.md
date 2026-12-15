# Local performance lab

Run the lab from PowerShell with Bun 1.4.5, Node.js 24, Docker Desktop in Linux container mode, and Playwright Chromium.

## Benchmark a type checker

When Bun 1.5 is available, compare `bun check -i` with `bun run typecheck` on the same commit, machine, and locked dependencies before changing the verification commands. Time several clean runs, unchanged repeat runs, and runs after the same source edit. Use isolated caches for each checker and record the versions, commands, and timings. Compare diagnostics and exit codes on clean source and deliberate type errors in both the application and tooling projects.

## Benchmark a checkout

```powershell
bun install --frozen-lockfile
bun x --no-install playwright install chromium
./scripts/performance/benchmark.ps1 -Label before-roster-change
./scripts/performance/benchmark.ps1 -Label after-roster-change -Baseline before-roster-change
```

The benchmark is opt-in. It builds the production image from the current checkout, including working tree edits, and uses separate Docker containers and databases. The full profile runs the unit, browser, runtime parity and fixture suites before measuring the real application. `-Profile smoke` runs a smaller correctness set, the browser audit, and an emulated mobile workload. Each measured workload starts from a fresh synthetic database and writes only to that database. The runner cleans up its Docker resources and keeps the evidence in `.artifacts/performance/`.

The first run downloads the Linux browser and build dependencies. On a slow connection, `-HarnessBase <trusted-local-image>` can reuse an existing Node 24 image with matching Playwright Chromium and system libraries. The runner still installs Ashbal's locked dependencies in a separate directory. Use the same base for both runs in a comparison.

Open `<label>-report-v1.html` for charts or `<label>-card.md` for a short summary. The manifest tracks stage outcomes and links to raw measurements. The metrics JSON records the report format separately from the workload protocol. Regenerate a report from its saved artifacts with `node scripts/performance/benchmark-card.mjs <label> [<baseline-label>]`.

Use unique labels and compare on the same machine with the same container limits, browser, fixture, workload and network settings. Run before and after several times for timing claims. A cold run opens the app in a fresh browser context. First paint measures the initial document, while UI-ready waits for the signed-in controls. Sync measures delivery of a mark between separate browser contexts. Browser emulation, local Docker timings and wire-byte estimates describe this test setup. Physical devices, carrier billing and Railway latency require separate evidence.

Use `$benchmark-ashbal` to run and interpret the benchmark and `$maintain-ashbal-benchmark` to update journeys and fixtures. See the [Wartaqi benchmark](https://github.com/NasoohOlabi/wartaqi/tree/6509547/scripts/performance) for the reference workflow.

## Hotspot bandwidth

Use the opt-in hotspot workload to separate mobile data from local traffic. Build the production image before editing application code. Keep the same benchmark files, browser, operating system, sample count and host load for the candidate. A previously built image works even after the checkout changes. The manifest records the immutable Docker image ID and the checkout used to run the harness.

```powershell
./scripts/performance/build.ps1 -Tag ashbal-hotspot:before
./scripts/performance/benchmark.ps1 -HotspotImage ashbal-hotspot:before -Profile smoke -Label hotspot-check
./scripts/performance/benchmark.ps1 -HotspotImage ashbal-hotspot:before -Label hotspot-before
# After the application change
./scripts/performance/build.ps1 -Tag ashbal-hotspot:after
./scripts/performance/benchmark.ps1 -HotspotImage ashbal-hotspot:after -Label hotspot-after -Baseline hotspot-before
node --test scripts/performance/hotspot-meter.test.mjs
node scripts/performance/hotspot-report.mjs hotspot-after hotspot-before
```

Protocol 2 runs one signed-in administrator on Attendance and three already paired, auto-approving stations. The app and a restored PostgreSQL 17 database run in separate containers, each limited to one CPU and 512 MiB. Four isolated Chromium phone contexts use the real service worker, QR decoder, local WebRTC channels and server endpoints. The benchmark provides synthetic QR video and a common proxy address. It provisions the account, station cookies and cards outside the measurement. Each arm gets fresh browser storage and a fresh database. The cloud-only control removes only the discovery advertisement from responses. Both arms upload immediately.

The shared loopback proxy simulates 80 ms round-trip latency with a combined 1,000,000 bytes/s down and 250,000 bytes/s up. Cold startup has a fixed 45-second window so precaching is charged consistently. Four subsequent windows cover idle, active scanning, loss of internet with Wi-Fi still up, and automatic recovery. The outage disconnects the proxy including existing sockets. The browsers stay logically online. Recovery lasts 32 seconds to include station backoff. The runner checks each submitted card and its Present event in PostgreSQL, queue depth, server acknowledgements and shared scan totals. A missed scan, lost peer count, incomplete upload or overrun fails the sample.

| Profile | Students | Events before scanning | Idle, active and outage windows | Online + outage scans |        Pairs |
| ------- | -------: | ---------------------: | ------------------------------- | --------------------: | -----------: |
| Smoke   |       48 |                  2,488 | 18 s each                       |                 3 + 3 |            1 |
| Full    |      480 |                121,529 | 32 s each                       |                24 + 6 | 2 by default |

Use `-Samples` for more full pairs. The order alternates each pair to limit warm-up bias. Compare the median of each run's upload plus download. The warm subtotal covers all four post-startup windows. Compare peers against cloud on the same image to measure the cost of enabling local sharing. Compare peers against the previous image's peers to evaluate the 50% optimization target. These comparisons answer different questions.

Reports are under `.artifacts/performance/`. Open `<label>-report-v1.html` and `<label>-card.md`. The manifest links to per-sample JSON with captured timings, checks and route counts. WAN bytes estimate HTTP headers, compressed bodies, socket upgrades and WebSocket frames. Local payload counts outgoing application data once per recipient. TCP, TLS, WebRTC transport overhead, carrier billing, radio behavior, phone suspension, physical camera quality and hotspot routing require field measurements. The dedicated workload runs separately from the general checkout suite. The runner removes its containers and fixture password. The supplied images remain available for repeat runs.

## Signed-in homepage deployment navigation

Save a verification build at the baseline revision. After applying the candidate changes, build again and run the comparison from the checkout with this script.

```powershell
bun x --no-install vite build --mode verification --outDir .artifacts/deployment-baseline --emptyOutDir
# Apply the candidate changes before this build.
bun x --no-install vite build --mode verification --outDir .artifacts/deployment-candidate --emptyOutDir
node --import tsx scripts/performance/deployment-sync.mjs .artifacts/deployment-baseline .artifacts/deployment-candidate > .artifacts/deployment-sync.json
```

Each of the three baseline and candidate samples uses a fresh Chromium context and synthetic signed-in session. The script measures when the homepage first shows **Go to app**, then repeats after a service worker is active. It leaves the page idle for 35 seconds before switching the deployment on the same origin. The recovery timer measures a user-initiated reload through the new revision's **Go to app** button. A timeout leaves the latency field empty. Use `--samples`, `--idle-ms` and `--recovery-ms` to change those settings for both builds. Protocol 2 measures the next navigation. Collect a new baseline for this protocol.

The JSON includes build fingerprints, uncompressed asset sizes, startup and recovery times, HTTP requests by route, WebSocket upgrades and WebSocket frames reported by Chromium. Cold counts include service-worker installation. Warm counts include three seconds after the signed-in homepage and its worker controller are ready, which captures Chromium's startup worker check. The candidate fails if any HTTP request occurs during the idle window or the new homepage misses the recovery window. Recovery counts stop when the new homepage is visible or the window ends. This loopback test measures the built browser code against synthetic API and Socket.IO responses. Asset sizes describe the build on disk. Carrier traffic, provider cost and Railway rollout latency require separate measurements.

## Student search

Save a verification build before editing and build the candidate into a second directory.

```powershell
bun x --no-install vite build --mode verification --outDir .artifacts/search-baseline --emptyOutDir
# Apply the candidate changes before this build.
bun x --no-install vite build --mode verification --outDir .artifacts/search-candidate --emptyOutDir
node --import tsx scripts/performance/student-search.mjs .artifacts/search-baseline .artifacts/search-candidate .artifacts/search-comparison.json
```

The runner alternates fresh Chromium contexts across both builds, each with a 480-student synthetic course. It measures input-to-paint p50 and p95 for seven queries and records how the fourth choice ranks on the next visit. It defaults to phone emulation and 4× CPU slowdown. Set `ASHBAL_SEARCH_MODEL=desktop` for unthrottled desktop measurements. Run without other browser or build workloads for comparable timing. The API responses are synthetic.

## Browser audit and fixture maintenance

The audit follows administrator, teacher and student actions through real Rust handlers and PostgreSQL, using synthetic browser accounts. It records individual journeys for roster, assignment, courses, membership, attendance and corrections, notes, memorization, course points and QR card export. Check `audit.mjs` for the exact assertions. Existing Playwright specs still cover controls and edge cases such as simulated native prompts. Physical cameras and sensors, external OAuth providers and Telegram delivery have their own verification paths.

Both benchmark profiles run the browser audit on an emulated 800 × 360 Android phone for teacher attendance and notes, dashboard, and student attendance. The audit checks horizontal fit, control reachability, and the first dashboard follow-up name before scrolling. It verifies teacher writes after reload and student visibility in a separate session. The audit JSON lists synthetic PNGs for the dashboard and student portal in English and Arabic, plus attendance and note entry. Review these screenshots alongside portrait and desktop evidence when changing UI or benchmarking an optimization. The H+ timing workload keeps its existing viewport and network setup.

The small and large datasets exercise the same features at different volumes. To update their scale, run [workload-profile.sql](workload-profile.sql) with `psql -X -qAt -v ON_ERROR_STOP=1 -f` on an authorized private clone or a synthetic database. It returns aggregate counts, role and event mixes, and enrollment percentiles. Use those numbers to tune [fixture.sql](fixture.sql) and the sizes in [prepare.ps1](prepare.ps1). Keep any source archive private and share only aggregate shape; all benchmark names, identifiers, phones, credentials and events come from the synthetic generator. Follow the [Railway runbook](../../docs/railway-setup.md) when working with a private clone.

## Offline user journeys

Run the dedicated offline benchmark against the production image on a prepared synthetic database.

```powershell
bun install --frozen-lockfile
bun x --no-install playwright install chromium
./scripts/performance/prepare.ps1
./scripts/performance/build.ps1 -Tag ashbal-perf:offline
./scripts/performance/run.ps1 -Mode offline -Image ashbal-perf:offline -Label offline-phone

$env:ASHBAL_PERF_OFFLINE_DEVICE = 'desktop'
./scripts/performance/run.ps1 -Mode offline -Image ashbal-perf:offline -Label offline-desktop
Remove-Item Env:ASHBAL_PERF_OFFLINE_DEVICE
```

The default phone is Chromium with iPhone 13 viewport and touch emulation. Use `-Fixture large` for the larger synthetic notebook. The runner clones the template into a network-local PostgreSQL container and removes the clone and web container even when checks fail. Keep the fixture template for repeat runs. To run alongside another lab, use a unique `-ResourcePrefix`, fixture password path, app port and proxy port. Use the same image, fixture, device and host load for timing comparisons.

Every entry in [the executable catalogue](offline-scenarios.mjs) has three cases. Each case warms the browser through the real sign-in and service worker. Fresh browser contexts share only fixture sessions, and sign-out gets a separate session.

Offline protocol 2 checks that a prepared homepage stays readable during an outage and a fresh navigation needs a connection.

| Case        | What the browser must show                                                                                                                                                                                                                                                                                                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `offline`   | With Chromium disconnected, close the prepared page, open the feature again and complete its action within six seconds.                                                                                                                                                                                                                                                                             |
| `stalled`   | Keep `navigator.onLine` true and withhold the private API requests. Verify a useful visible result within one second. For saves, check the projection or committed-save feedback while the request is still withheld.                                                                                                                                                                               |
| `reconnect` | With the feature open, disconnect and check the interaction within one second. For saves, close and reopen the page offline and verify the saved result within six seconds. Restore the network and verify delivery from an independent browser context within twelve seconds. Attendance and notes also drop a successful write response, retry the same payload and count matching server events. |

| Feature area      | Workflows in the catalogue                                                                                                                                                                                                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public and access | Homepage, first sign-in, sign-out, student-only attendance, local language and theme, account settings, private QR export and Telegram diagnostics                                                                                                    |
| Teacher notebook  | Dashboard, attendance search, date and filters, Present, inferred absences, Excused, clear, summary, chart download, QR availability, student search and profile history, tagged note, contact fields and roster export                               |
| Points            | Pages, manual points, Awqaf assessments, student memorization, course totals and Excel                                                                                                                                                                |
| Administration    | Course list, create/edit, close/reopen, add student with or without enrollment, roster edit/deactivation, enrollment/withdrawal, course group assignment, material receipts, groups, teacher directory, history, correction, workbook and own profile |

Credential and provider-backed controls have explicit connection and privacy expectations. Normal data saves are checked for a visible local result, survival across restart, and confirmed server delivery. Physical Safari installation, native camera capture, operating-system sharing, external OAuth clients and Telegram delivery require their dedicated checks.

Open `<label>-offline.md` for the timings and `<label>-offline.json` for assertions, API routes held, retry evidence and metered requests. A failed online preparation means the offline assertion was never reached. Any failed assertion exits nonzero after writing the reports, leaving verified behavior and gaps visible in the same run. The offline mode is opt-in. The regular benchmark and CI gates remain separate.

Run `bun run verify:offline` for the browser regression gate covering supported local behavior and connection requirements. The [coverage audit](../../docs/sync-verification.md) maps regular browser cases to these checks and the corresponding production benchmark scenarios.

To reproduce a single stalled-save case quickly:

```powershell
$env:ASHBAL_PERF_OFFLINE_FILTER = '^points-pages/stalled$'
./scripts/performance/run.ps1 -Mode offline -Image ashbal-perf:offline -Label offline-stalled-pages
Remove-Item Env:ASHBAL_PERF_OFFLINE_FILTER
```

## Four QR attendance stations

Use the production image and a fresh large synthetic database per run.

```powershell
./scripts/performance/prepare.ps1
./scripts/performance/build.ps1 -Tag ashbal-perf:qr
./scripts/performance/run.ps1 -Mode qr-stations -Image ashbal-perf:qr -Label qr-stations-a
```

Two independent sign-ins for the same owner create four stations. Four Chromium device profiles feed synthetic images through the site's camera and QR decoder. The test starts each device on H+, then combines 2 seconds of simulated latency at 48 kbit/s down and 12 kbit/s up, offline intervals, and requests that never reach the server. It reloads one station offline. After recovery it drops one successful scan response after the Rust handler commits. The owner approves the queues concurrently and PostgreSQL must have exactly one Present event per distinct student. One card is scanned on all four stations.

Read `<label>-qr-stations.json` for the network transitions, per-card local feedback times and exact-ledger assertion. Protocol v2 ties each observation to the painted QR payload and its committed queue write or successful reply. `timing.misses` counts observed presentations that missed the 1.45-second budget. `timing.probeErrors` counts failures of the observer, and any difference between `expectedPresentations` and `attempted` shows how much of the workload never ran. `delivery` checks the expected station/card submissions and distinct approved attendance in PostgreSQL. `timing.missesDelivered` counts timing misses that still reached review.

Run the same harness against each image in alternating order and keep the raw reports for both passes and failures. Match the harness and fixture checksums, browser version, CPU slowdown, web and database limits, network settings and fixture counts. Avoid parallel browser and build jobs during measurements. The web and PostgreSQL measurements cover container CPU time and block I/O. Disk footprint records app image bytes and before/after PostgreSQL database, WAL and station table sizes. HTTP upload and download estimates count headers and encoded bodies at the loopback proxy. Physical permissions, screen wake, printed-card readability, storage retention and carrier traffic need device or provider checks.

## Individual workloads and storage experiments

The standalone lab commands use the named `ashbal-perf-lab` network by default. Each run clones one database template and drops its clone afterward. Pass `-Mode audit -IsolateDatabase` to run only the browser audit.

Build the baseline image from the pinned source revision before measuring a candidate. This comparison used `7f5ae9a` and PostgreSQL migrations through 022 for its baseline.

```powershell
bun install --frozen-lockfile
bun x --no-install playwright install chromium
./scripts/performance/prepare.ps1 -ThroughMigration 22
./scripts/performance/build.ps1 -Tag ashbal-perf:baseline
./scripts/performance/run.ps1 -Image ashbal-perf:baseline -Label baseline-a -Mode hplus
./scripts/performance/run.ps1 -Image ashbal-perf:baseline -Label baseline-b -Mode hplus
./scripts/performance/run.ps1 -Image ashbal-perf:baseline -Label baseline-load-a -Mode stress -Fixture large
./scripts/performance/run.ps1 -Image ashbal-perf:baseline -Label baseline-load-b -Mode stress -Fixture large
node scripts/performance/report.mjs .artifacts/performance/baseline-a-hplus.json
```

Run workloads serially and use fresh containers from the same two images in each final comparison. Both services have a one-CPU quota and a 512 MiB limit. The H+ model uses a 600 ms simulated latency, 400 kbit/s download, 100 kbit/s upload, and 2× CPU slowdown on emulated phones. It covers first sign-in, online teacher-to-student delivery, note save, warm reload, offline edits and reconnection. The LAN run also opens administrator Settings. Current migrations seed 48 learners and 2,488 events in the small fixture and 480 learners and 121,529 events in the large fixture. Seven concurrent authorized readers perform 56 validated reads.

The proxy counts real HTTP messages, including service-worker fetches and socket upgrades. It counts encoded bodies and HTTP headers and includes WebSocket frames under their connection. It excludes TCP and TLS framing. Simulated network timing comes from Chromium. Container CPU uses the cgroup usage delta, and sampled working set uses current memory minus inactive file pages. Lifetime memory peaks are separate from the sampled working set. Compare equivalent successful jobs and report failed operations alongside byte counts.

Use `storage.sql` with `psql` against the appropriate local fixture. It reports logical row counts, relation bytes, and whole-database bytes. Measure `pg_wal` and the complete data directory separately when comparing Docker volume footprint. Equal rewrites on both databases avoid counting the compacting effect of index rebuilds as a schema saving.

For the compact schema comparison, prepare the baseline templates with `./scripts/performance/prepare.ps1 -ThroughMigration 22`, then run `./scripts/performance/compare-storage.ps1 -Label storage-a` and repeat with another label. The script compares identical database clones after equal event table rewrites and checks that the ordered canonical ledger digest matches. For candidate browser and load runs, pass `-Migrations @('neon/023-compact-attendance.sql','neon/024-ledger-invalidation.sql','neon/025-enable-attendance-packing.sql') -ReclaimEvents`. Use `-Mode hplus-dashboard -Fixture large` for administrator first open, attendance, summary, notes, correction and history paging. `-Mode hplus-warm` measures active work separately after a 95-second idle window. Set `ASHBAL_PERF_BLACKHOLE_WS=1` to test a network that silently drops WebSocket upgrades.

Use `-IsolateDatabase` to restore the same fixture into a fresh PostgreSQL container for each run when other scenarios might have changed the shared cluster's working set. `-Mode lan-preparation -Fixture large` opens Settings to load the full administrator notebook, then checks the dashboard and saved course totals after disconnecting. Automatic background preparation depends on how quickly the initial focused read returns.

For a runtime comparison, run `./scripts/performance/pair.ps1 -ControlImage ashbal-perf:candidate -CandidateImage ashbal-runtime:native-v1 -Label runtime-ab` after preparing the current migrations. The two web containers receive the same requests against separate copies of the small fixture. The report stores response digests and statuses. Add `-KeepRunning` to inspect the two loopback endpoints on ports 48717 and 48727. Stop `ashbal-pair-control` and `ashbal-pair-candidate` and drop `ashbal_pair_control` and `ashbal_pair_candidate` on the disposable `ashbal-perf-db` before re-creating a retained pair.

When Cargo registry downloads are unavailable in Docker, run `cargo fetch --locked --manifest-path rust-sync/Cargo.toml` on the host and use `build.ps1 -UseCachedRuntime`. It builds the frontend with the installed npm packages and builds Rust in an offline Docker container using the host Cargo registry and the same Bookworm compiler as the Dockerfile.

Reports and the generated fixture password live in the ignored `.artifacts/performance` directory. Stop only the named `ashbal-perf-db` container when finished. The lab has no provider connection.
