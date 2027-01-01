# Student name hint

Administrators adding students from the dashboard, a course or an invitation, and staff editing a student, enter a full name one letter away from an accessible active record. A single match appears below Last name after a pause. The draft stays unchanged and Save still opens the existing review. Exact matches and ties get no inline suggestion.

Run `bun run verify:ui e2e/student-names.spec.ts e2e/quick-attendance.spec.ts`.
