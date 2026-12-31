# Homework follows course points

- As an administrator, turn off **Settings → Courses → Edit → Show points and homework**. The course loses its Homework link and activity bell. A saved course homework link returns to Attendance.
- As a student, switch from My homework to the disabled course. My attendance opens without a homework card or tab. A saved link makes no homework requests.
- Students cannot submit work and staff cannot review it while disabled. Unfinished drafts trigger no reminders. Re-enable points to resume using the saved work.

Run `bun run verify:ui e2e/roles.spec.ts e2e/homework.spec.ts e2e/course-points-visibility.spec.ts e2e/mobile-landscape.spec.ts -g "empty student overview|student saves and corrects homework|course Points visibility"` and the migrated PostgreSQL test `publication_reports_reviews_and_standings_reconcile_in_postgres`.
