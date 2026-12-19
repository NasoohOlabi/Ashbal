# Work log

## 2026-12-19 Asia/Damascus - Compact profile menu

The owner selected the third profile menu design. Show the identity once, open saved accounts through Switch, keep theme and language on one row and leave administrator Settings in the main navigation. Repository verification passed with 347 tests and 20 skipped. Verified 32 synthetic English and Arabic browser cases across desktop, portrait and landscape, plus six offline cases. Physical devices and live account switching remain unverified.

PR #231 exposed an outdated cross-tab messaging test on desktop and mobile. Reproduced its timeout, opened Switch before choosing the second account and verified that the previous account’s delayed answer stays private. All six focused browser checks passed.

## 2026-12-19 Asia/Damascus - Optional verses in Surah mode

Added single verses and inclusive ranges to Points entry, offline delivery and saved records. Explicit verses earn no page credit. Six synthetic English and Arabic browser cases passed across desktop, portrait and landscape. Live persistence remains unverified.

## 2026-12-19 13:57 Asia/Damascus - MCP course enrollment

The owner requested changing automatic enrollment through MCP. Advertise the existing optional enrollment field in the Rust tool catalog and include the mode and available revision in course lists. Keep the existing administrator write permissions. Added a synthetic MCP round trip for automatic and manual modes. Production readback via the existing course workflow confirmed the selected mode. Local verification passed 347 tests, lint, build and the artifact boundary check. An in-memory MCP client confirmed both modes, omission, invalid types and teacher restrictions. CI covers the Rust and PostgreSQL integration test.

## 2026-12-19 13:04 Asia/Damascus - Offline Points (PR #227)

The owner requested offline access and testing for Points. Cache opened lists, form options and course tallies per staff grant. Queue entries locally and replay the original requests on reconnect. Keep the work log reset from #226. After integrating page entry tracking, 347 unit tests and 18 focused bilingual browser checks passed. Live delivery remains unverified.

## 2026-12-19 13:14 Asia/Damascus - Points search integration

Resolve the PR #227 conflict with #224 by passing attendance ranking data and offline state together. Six bilingual offline checks and two ambiguous-name ranking checks passed in synthetic Chromium. The coverage audit mapped 313 cases. Live accounts remain unverified.

## 2026-12-19 13:32 Asia/Damascus - Points keyboard integration

Resolve the PR #227 sitemap conflict with #223 while preserving offline recovery and keyboard coverage. Six bilingual offline checks and two instructor picker checks passed in synthetic Chromium. Physical keyboards and live delivery remain unverified.
