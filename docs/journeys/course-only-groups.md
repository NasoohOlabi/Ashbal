# Course groups

An administrator opens Students, selects a course and filters by group. Only students in that course group appear. Switching courses clears the filter. Student information lists groups beside their courses. Settings / Courses / Groups / Move student accepts only enrollments in that course. Teacher access stays unchanged.

Run `bun run verify:ui e2e/courses.spec.ts e2e/roster-crud.spec.ts --grep "course enrollment and same-day|groups belong"` and `bun run test tests/course-export.test.ts`.
