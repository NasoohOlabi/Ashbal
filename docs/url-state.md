# URL state

`src/queryState.ts` owns view state: tab, date, from/to summary bounds, student search q, group, tag, student and all (include inactive). Tabs push history; filters replace it. Absent date defaults to local today; absent summary bounds mean this calendar month through today. Explicit date values make shared views stable across days. Tab changes clear the note-specific student/tag filters, keeping global search/group filters.

In the teacher notebook, `studentScope=all` opens all active students and `studentScope=inactive` opens historical students in Students. The default is **My students**.

Drafts, open correction forms, temporary status and fetched data stay in React. Better Auth keeps the session in a same-origin HttpOnly cookie. Recipients sign in with their own accounts to open shared notebook links.

Course History uses `view=courses&courseView=history&course=<course-id>` and belongs to Courses. Administrator History & corrections uses `view=history`. Older `tab=history` links resolve to the administrator history. Student edit links use `view=edit-student&student=<student-id>`; older Settings links with a student ID still open the edit form.

Focused History pages use the server sequence cursor `before`. Once the full notebook is available, `historyEnd` marks the exclusive end of a 100-row page in the oldest-first filtered list. Appends leave older pages in place. Changing the view, course, student, search or group clears both cursors.

Student memorization uses `memoView`, `memoScope`, `memoSearch` and `memoPage` for the display mode, enrollment filter, search and selected page. In-place changes replace the current URL. The preferred display mode is also saved locally. Quick recording drafts stay in the dialog.
