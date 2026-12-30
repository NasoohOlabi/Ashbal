# Course items on My attendance

As a student, open **My attendance** for a course with **Show points and homework** turned off. The memorization suggestion and points summary are absent. The homework card and navigation tab are hidden. Attendance follows the student information.

With **Show points and homework** enabled, the suggested page and points total appear. Selecting the points summary opens the course’s page records.

Run the [student overview journey](../../e2e/roles.spec.ts) in English and Arabic on desktop, phone portrait and 800 × 360 landscape.

```powershell
bun run verify:ui e2e/roles.spec.ts --grep "empty student overview"
```
