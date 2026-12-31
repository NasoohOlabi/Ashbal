# Review matching active student names

An administrator opens Students, chooses All students in the course picker, then selects **Possible duplicates** under Student status. The Arabic option is **تكرار محتمل**.

The roster compares active records using the same normalized full and split names as registration. It groups matches before search, group filters and table sorting. Compare attendance, groups and courses, then open each profile separately. Back restores the filter. Matching names can belong to different people. This filter makes no changes to students or attendance and works with the loaded roster offline.

Teachers and course-specific views retain their usual scope even with a shared filter URL.

Run `bun run verify:ui e2e/student-names.spec.ts --grep "possible duplicates"` to check spacing variants, identical names with different histories, profile links, offline filtering and teacher scope.
