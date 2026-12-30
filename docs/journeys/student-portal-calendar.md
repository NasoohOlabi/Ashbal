# Student attendance calendar

In My attendance, students see their selected course totals and the latest marked day. Choose a marked day to read its course and status. Move between months within the recorded range. Switching courses resets the calendar. No attendance edits are available.

Run `bun run verify:ui e2e/table-pages.spec.ts e2e/roles.spec.ts -g "student portal calendar|student sees only"` for English and Arabic navigation, course isolation, offline access and revocation.

Run `bun run verify:offline e2e/role-replica.spec.ts` to check all 240 cached days across eight months, including the oldest excused day. The database-backed `e2e/workspace-sync.spec.ts` checks that the selected status follows teacher changes through reload, removal and correction.

The Docker offline audit checks the seeded October 31 calendar mark during preparation and again in the `student-portal` offline, stalled and reconnect scenarios. The synthetic fixture and timing budgets are unchanged.
