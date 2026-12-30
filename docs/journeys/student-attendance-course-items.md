# Course items on My attendance

As a student, open **My attendance** for a course with **Show points** turned off. The memorization suggestion and points summary are absent. The overview still shows due homework or the homework empty state. If there are only earlier assignments, attendance follows the student information without an overview panel.

With **Show points** enabled, the suggested page and points total appear. Selecting the points summary opens the course’s page records.

Run the [student overview journey](../../e2e/roles.spec.ts) in English and Arabic on desktop, phone portrait and 800 × 360 landscape.

```powershell
bun run verify:ui e2e/roles.spec.ts --grep "empty student overview"
```
