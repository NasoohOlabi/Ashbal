# Parent course visibility

An administrator opens Settings → Courses → Edit course, turns off Show course to parents and saves. On refresh, linked parents still see each child and other attendance. The hidden course, recorded marks and inferred absences disappear from cards and history. Turning the switch back on restores history. Student and staff access stays unchanged.

Run `bun run verify:ui e2e/course-points-visibility.spec.ts e2e/roles.spec.ts` and the Rust visibility tests against disposable PostgreSQL with `cargo test --manifest-path rust-sync/Cargo.toml visibility -- --include-ignored`.
