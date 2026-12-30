# Dashboard student scope and count

As an approved teacher, open **Attendance & notes** from Home in the staff workspace.
The scope dropdown next to the heading shows **My students** and the assigned active
student count for the selected course. Switch to **All active students** to update
the badge and the dashboard. Reload to restore the selection from the URL, then
switch back to **My students**. The dropdown is one touch target and one keyboard
focus stop. The count is available to screen readers as the dropdown description.
Administrators continue to see the course student count.

Run `bun run verify:ui e2e/teacher-student-scope.spec.ts` for the English and
Arabic desktop, 320px phone and 800 × 360 landscape checks and screenshot evidence.
Run `bun run verify:offline e2e/teacher-student-scope.spec.ts` to check scope selection, counts
and reload on the prepared dashboard after disconnecting.
