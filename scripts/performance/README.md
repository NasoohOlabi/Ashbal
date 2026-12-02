# Local performance lab

Run the lab from PowerShell with Bun 1.3.0, Node.js 24, Docker Desktop in Linux container mode, and Playwright Chromium.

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

## Signed-in homepage deployment refresh

Save a verification build at the baseline revision. After applying the candidate changes, build again and run the comparison from the checkout with this script.

```powershell
bun x --no-install vite build --mode verification --outDir .artifacts/deployment-baseline --emptyOutDir
# Apply the candidate changes before this build.
bun x --no-install vite build --mode verification --outDir .artifacts/deployment-candidate --emptyOutDir
node --import tsx scripts/performance/deployment-sync.mjs .artifacts/deployment-baseline .artifacts/deployment-candidate > .artifacts/deployment-sync.json
```

Each of the three baseline and candidate samples uses a fresh Chromium context and synthetic signed-in session. The script measures when the homepage first shows **Go to app**, then repeats on a reload controlled by the service worker. It leaves the page idle for 35 seconds before switching the deployment on the same origin. The recovery timer ends when the new revision's script executes and **Go to app** is visible again. A timeout leaves the latency field empty. The default recovery window is 15 seconds. Use `--samples`, `--idle-ms` and `--recovery-ms` to change those settings for both builds.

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

The small and large datasets exercise the same features at different volumes. To update their scale, run [workload-profile.sql](workload-profile.sql) with `psql -X -qAt -v ON_ERROR_STOP=1 -f` on an authorized private clone or a synthetic database. It returns aggregate counts, role and event mixes, and enrollment percentiles. Use those numbers to tune [fixture.sql](fixture.sql) and the sizes in [prepare.ps1](prepare.ps1). Keep any source archive private and share only aggregate shape; all benchmark names, identifiers, phones, credentials and events come from the synthetic generator. Follow the [Railway runbook](../../docs/railway-setup.md) when working with a private clone.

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
