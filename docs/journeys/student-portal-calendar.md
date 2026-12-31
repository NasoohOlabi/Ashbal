# Student attendance calendar

In **My attendance**, students see their selected course totals and attendance marks on the calendar. Move between months within the recorded range. Marked dates show their status in the grid, with a legend underneath. Switching courses resets the calendar. In **Student profile → Attendance history**, staff can select a marked date to see its details and use the status radio buttons when they have edit permission for the active enrollment and open course.

Run `bun run verify:ui e2e/table-pages.spec.ts e2e/roles.spec.ts e2e/mobile-landscape.spec.ts -g "student portal calendar|student calendar edits selected attendance|student sees only"` for English and Arabic marks, the absence of student day details, staff editing, course isolation and access revocation.

Run `bun run verify:offline e2e/role-replica.spec.ts` to check all 240 cached days across eight months, including the oldest excused day. The database-backed `e2e/workspace-sync.spec.ts` checks that the calendar mark follows teacher changes through reload, removal and correction.

The Docker offline audit checks the seeded October 31 calendar mark during preparation and again in the `student-portal` offline, stalled and reconnect scenarios. The synthetic fixture and timing budgets are unchanged.
