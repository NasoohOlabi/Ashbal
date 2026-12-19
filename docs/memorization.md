# Memorization and roster groups

Open **Student information → Open memorization**. Switch between **Surahs**, **Pages** and **Map** without leaving the student. The browser remembers the last view. Search by Arabic or transliterated name, page or surah number. The course filter limits totals to work credited to that course.

Choose **Record** to find a page or surah, or select an unrecorded item directly from search or the map. **Complete** adds the missing portions of a surah. Review the verses, date and optional course before saving. Recording Al-A‘la alone leaves Al-Ghashiyah unrecorded even though both appear on page 592. To enter several pages, use **Record → Record a page range**. Overlaps add only missing portions. **Undo** reverses the last save together unless another change has superseded an affected page.

Open a page or surah to inspect dates, correct course credit or remove an individual portion. **Page history and corrections** groups complete pages with matching dates and credit. Expand a range there for whole-page corrections. The student keeps progress after group transfers, teacher changes and course closure.

Only complete pages count toward page points. **Courses → Memorization** shows administrators distinct complete pages credited to that course, including closed courses and withdrawn enrollments. A page split between courses counts once in the student's overall total and in neither course's page tally. Whole-page credit changes apply to all its portions. Opening the record from the course report preselects that course when available.

The 604-page Madani page and verse boundaries and transliterations come from [Tanzil metadata](https://tanzil.net/res/text/metadata/quran-data.xml) (© 2008–2009 Tanzil.info, CC BY). The map assigns a page spanning a juz boundary to the new juz. The server validates the page bounds for the requested surah and appends the new page state in the existing event ledger. Older whole-page entries represent every surah portion on the page. A partial page retains per-portion dates and credit. Explicit verse-range entries in Points remain separate records without page credit.

In **Settings → Courses**, open a course and choose **Groups**. An administrator can create a named roster group within that course, replace its teacher, or move a student to another group or to **Unassigned**. A group can have one teacher. The migration creates a group for each existing teacher assignment and attaches the assigned students. Student profiles, registers and course exports use the assigned group name. Use **Course teacher assignments** within Groups to manage teachers on course enrollments.

Browser staff can view every student's memorization, including historical pages on inactive profiles. Teachers can record and correct pages for any active student. The student portal continues to show that student’s own attendance. Both new workflows require a connection.

`students.group_id` links the roster to `groups`, and `groups.teacher_id` links the group to `teachers`. The database keeps the existing student teacher assignment synchronized for the teacher notebook's **My students** list. Memorization records and corrections append to `events`, with optional credit in `enrollment_id`. The latest event in database sequence order determines each page’s current state. Retries reuse the same operation ID.
