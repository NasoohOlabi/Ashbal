# Internal courses

In Settings → Courses, an administrator enables **Internal course (staff only)** and saves. Staff keep their existing permissions. The course stays enrolled and its history remains intact.

After a refresh, a student cannot select the course, use a saved link to retrieve its records, or retrieve it through the assistant. Parents still see their linked children and other attendance. The student and guardian projections exclude both recorded marks and inferred absences. Turning the switch off restores normal access. A disconnected device can retain an earlier snapshot until it reconnects.

Run `bun run verify:ui e2e/course-points-visibility.spec.ts e2e/roles.spec.ts`. Against disposable migrated PostgreSQL, run `cargo test --locked --manifest-path rust-sync/Cargo.toml -- --include-ignored` to check assistant history and tool output, attendance, homework, points, and achievements. Run the Rust parity test with the web binary to check public reports after a visibility change.
