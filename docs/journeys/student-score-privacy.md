# Student score privacy

As a student, open My homework with points enabled. Day and Last 7 days show personal work only. An old link with `homeworkView=standings` opens Day without requesting rankings, even when a legacy response advertises standings. Run `bun run verify:ui e2e/homework.spec.ts -g "student saves"`.

Run `publication_reports_reviews_and_standings_reconcile_in_postgres` against migrated PostgreSQL. The standings endpoint denies students with and without an explicit group. The assigned teacher can still read approved scores.
