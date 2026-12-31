# Teacher student scope

As an approved teacher, open **Home** for a course with assigned and unassigned
students. Use the scope dropdown at the left of the heading to switch between
**My students** and **All active students**. The count follows the selected scope.

Open **Attendance** and switch between **Session** and **Course summary**. Both
tabs share a row with the scope dropdown on their left in English and Arabic.
Switch scope to show the matching roster and count. The QR tab is available
when the notebook is online. The scanner has its own check-in flow.

In **Students**, find the same dropdown beside the search field. Use **Inactive
students** to find former students. In **Points**, the same dropdown filters the
staff records and the student options when adding points.

Run `bun run verify:ui e2e/teacher-student-scope.spec.ts e2e/points.spec.ts` for
desktop, phone portrait and Android landscape. Run
`bun run verify:offline e2e/teacher-student-scope.spec.ts` to check the scope
controls and attendance tabs on a prepared notebook after disconnecting.
