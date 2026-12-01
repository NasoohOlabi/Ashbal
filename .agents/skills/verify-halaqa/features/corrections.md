# History and corrections

## Sub-features

Inspect record details, undo note/attendance (and sample roster) with reason, retain originals, recompute projections and show duplicates/conflicts.

## How to get to it (user POV)

As an Administrator, open **Profile → Settings → History & corrections**. Use the Course picker to select open courses, closed courses, or records without a course. Open the course name and choose History for that course. While online as an Administrator, open **Correct this mark** on a saved attendance mark, supply a reason, and verify the resulting history and projected mark. In the editable sample, open History from the profile menu.

Open the three-dot menu for a record. Choose **Undo** on an ordinary record, enter **Reason**, then **Append correction**. Choose **Record details** to expand or collapse event JSON. Corrections and already-undone records offer details only.

## Driving it with Playwright

`e2e/courses.spec.ts` checks Settings navigation, reload and Back, old history URLs, course selection including closed courses, inactive student search, and appending a correction. Exercise both languages on desktop and mobile. Verify no History tab appears in the notebook navigation. `e2e/neon.spec.ts` checks that a Teacher opening either history URL reaches the dashboard. `e2e/roles.spec.ts` checks the Student portal on the history URL.

In `e2e/notebook.spec.ts`, undo the saved Arabic note, fill Reason with تصحيح and append. Assert the original row contains **Undone** and a separate **Correction: تصحيح** record exists. After reloading, check that the corrected note is absent from **Student notes** in Student information. Create two attendance statuses, undo the newest and verify the older status and summary return. With a paginated course history, use **Older records** and **Newest records** to check paging and return to the newest records. The Docker `hplus-dashboard` workload exercises the older-page read.

## Gotchas

Student snapshot history shows the student name and active state. Open Record details and confirm the original event is preserved. Attendance and note descriptions retain their dates, marks and text.

Corrections append; there is no delete. Reversal-of-reversal is unsupported. Restoring intent uses a fresh ordinary event. Original malformed rows remain in database and are counted invalid, not erased.
