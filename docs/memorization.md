# Memorization and roster groups

Open a student’s **Student information → Open memorization** to see their saved pages. **Record pages** accepts one page or an inclusive range from the 604-page Madani mushaf. Overlapping ranges add only missing pages and preserve existing credit. The student keeps each page after a group transfer, teacher change, or course closure.

Choose **Without a course** or one of the student’s active enrollments in an open course. The page list lets staff change or clear course credit and remove an incorrectly recorded page. **Courses → Memorization** shows administrators each student’s distinct credited pages, including historical credit from withdrawn enrollments and closed courses. Opening a student from this report preselects the course for new entries when credit is available. This report supplies counts for reward decisions.

Consecutive pages display as an inclusive range, such as `596 → 604`. A gap starts a separate range or single page. In student history, pages with the same date and course credit can share a row. Expand the row to change course credit or remove an individual page.

In **Settings → Courses**, open a course and choose **Groups**. An administrator can create a named roster group within that course, replace its teacher, or move a student to another group or to **Unassigned**. A group can have one teacher. The migration creates a group for each existing teacher assignment and attaches the assigned students. Student profiles, registers and course exports use the assigned group name. Use **Course teacher assignments** within Groups to manage teachers on course enrollments.

Browser staff can view every student's memorization, including historical pages on inactive profiles. Teachers can record and correct pages for any active student. The student portal continues to show that student’s own attendance. Both new workflows require a connection.

`students.group_id` links the roster to `groups`, and `groups.teacher_id` links the group to `teachers`. The database keeps the existing student teacher assignment synchronized for the teacher notebook's **My students** list. Memorization records and corrections append to `events`, with optional credit in `enrollment_id`. The latest event in database sequence order determines each page’s current state. Retries reuse the same operation ID.
