# Student roster

## Sub-features

Administrators manage assignments in Settings. Teachers open their assigned roster by default and can widen **Student scope**.

Open **Settings → Teachers** in English and Arabic on desktop and at 320px. Verify a teacher with approved access shows their group and an imported instructor with no group still appears with no active access. Reload the Teachers URL to check it stays selected. Check that the list remains readable without horizontal scrolling.

Create a teacher profile, update the phone, email and notes, and reopen it to check the saved values. Confirm removal and verify the teacher disappears from the directory. Open a group directly and verify the editable name, teacher and course appear before membership controls. Create a group with an existing course, move a student, then confirm removal. Check that the student and historical records still exist after removal. A direct server attempt to save a group without a course must fail.

In **Students**, verify separate name, group name and action columns. Check that Group name comes from the assigned group in All students and selected courses. Leave another student unassigned and verify the em dash. Use distinct legacy roster and enrollment fixture values and assert they are absent. Switch courses and reload. Check 320/390/430px in English and Arabic.

On the notebook **Students** page, check that Refresh shares the row with Find a student and Group at those widths and on desktop. Verify the localized tooltip and 44px touch target. Search for a partial name that matches two students with the same given name. The closer full-name match should come first by default, and clearing the query should restore the original order.

Use the same search field to find a synthetic student by assigned group name and by a contiguous part of their phone number. Paste a formatted number, try Arabic-Indic and Persian digits, and verify that changing a digit produces no match. Check the localized hint and keep the search inside the selected course and group.

In a selected course, open **By group** and switch between two named roster groups. Check that a search narrows the group rows and reload keeps the sub-tab. Open a student's move arrow, cancel, and confirm their group is unchanged. Move them to an empty group and reload to verify the assignment. Confirm their course membership and history are still available. Verify 44px move controls and no horizontal overflow in English and Arabic. Sign in as a Teacher and verify only their groups appear by default. Choose **All active students** to browse other groups. The move action is absent.

On compact screens, the first record appears immediately after the roster toolbar. Sort and Filter offer the visible fields. At 320px with a course selected, verify the toolbar wraps and keeps the heading and Export students readable. Each student's full name opens Student information directly. The mixed roster shows a status icon beside the name. Phone and attendance share a row. Check that group name and courses stay readable. Check that Back returns to the roster. Verify sorting and filtering from the toolbar, reload and clearing. Check the wide table still has sortable headers and separate name columns.

Open **Add student** from the dashboard and Administrator **Settings → Students**. Verify the creation form has no student table or table controls below it in English and Arabic, on desktop and mobile. Save or cancel and confirm the table returns with separate **First name**, **Last name**, **Group name / اسم المجموعة**, **WhatsApp**, **Teacher**, and **Actions** columns. Select All students to reveal Status. Create and edit a synthetic student with separate given/family names, save, and reopen Edit to confirm the fields persisted independently. Include a compound Arabic given/family name, active/inactive students and a legacy unsplit name with a blank family name that remains editable.

Create a student with just a first and last name. With an inactive namesake in the register, submit the same names and verify the form asks for the father's name without losing the draft. With the same father, verify that a missing year prompts for it, an exact match is blocked, and a different year saves and distinguishes the two records. Verify that unique names hide the father's name, shared names show it where available, and filtering to one namesake preserves the label. Repeat the creation path from a course and verify a rejected create adds no membership. Check the roster and attendance in English and Arabic at desktop and 320px widths.

In **Settings → Students**, verify the person-plus icon shares the heading toolbar with Sort and Filter. At 320/390/430px, verify the pencil sits beside the name fields and WhatsApp shares the number line. Both icons open their forms directly, have localized accessible labels and tooltips, and retain 44px tap targets. Desktop keeps the Actions column.

Find a student is visible above the **Settings → Students** register. Search by given name, family name or full name in English and Arabic. Verify partial names, column filters, the empty message, clearing and reload. Check the field fits at 320px and that the notebook roster keeps its own search.

As an Administrator, enter Students and verify the saved default course is selected. Without a default, the **All students** course scope opens. The activity filter defaults to Active students. Verify Inactive students shows only inactive students, and All students shows the full register with Status. Check that the count follows the selection and the filter survives reload. Search and group filters narrow the table. Current attendance, dashboard and Points use active students. Historical course summaries retain inactive memberships. Teachers can open inactive profiles and view their history from **Student scope**. Attempt a new note or attendance event for an inactive student directly against the server and verify denial with no appended rows. Exact retries for eligible students remain accepted.

Verify a distinct labelled **Courses** column with localized None for zero active memberships and all four named badges for a four-course student, including a closed course but excluding a withdrawn membership. Keep course names separate from group names. Check course-filter switching, reload, desktop/landscape use of space and an expandable course list at 320/390px in English/Arabic; every course name must remain reachable without page-level overflow. Account actions use the existing profile menu and `e2e/profileActions.ts` helpers.

## How to get to it (user POV)

Verify the primary Students columns **First name**, **Last name**, **Phone**, **Attendance** before group name, courses, status and actions. Use explicit compound names, a leading-zero phone, a missing phone and an inactive historical student. Open student must show Student information with those values, status totals, effective recorded-session percentage and history. Take attendance is a separate eligible action. All students aggregates attendance across accessible courses and unscoped marks, while a course filter narrows it. Include corrections, legacy statuses and genuinely unmarked dates. Reload, Back, unknown/foreign student IDs and English/Arabic 320/390px paths must preserve profile privacy, labelled fields, LTR phones and no horizontal table scrolling. Student responses must not include staff contact/name-part fields.

The Student portal shows Student and Group name in separate labelled fields. Staff selectors display names. Student snapshot history retains its raw record under Record details. Check the role and dashboard browser tests.

## Driving it with Playwright

On desktop and an emulated Arabic phone, search `ابرا` for a synthetic student with the family name `إبراهيم`. Verify the partial name and a typo both find the student, an unrelated query shows the empty state, and clearing restores the list. Check the search combines with group and course scope, and that free-text column filters handle typos while phone lookups stay literal.

Run `e2e/roles.spec.ts` for Administrator student creation and editing. Run `e2e/notebook.spec.ts` to verify Arabic roster search and attendance and notes for enrolled students.

## Gotchas

Use a row-scoped locator because editable names/groups repeat. Renaming must preserve attendance/note references. Deactivation does not delete history.

The Administrator register stacks distinctly labelled fields at phone widths. Verify English and Arabic labels, row-scoped Edit, and no horizontal table or page overflow at 320/390/430px. Keep synthetic table screenshots under ignored `.artifacts/verification/`. Apply ordered migrations through `neon/007-student-profiles-handbooks.sql` before testing the updated administrator API against a disposable database; local/synthetic proof does not establish deployed migration status.

Verify optional WhatsApp, location and birth year fields on create and edit, including blank clearing, reload and distinct labelled roster columns at 320/390px in both languages. Birth year is a year only.

Check notebook Students and grouped/searched attendance column geometry on desktop in both languages: Group name stays compact, Student receives the remaining width, and group text is centered under its header even when the text direction differs. Check labelled mobile fields, direct actions and readable longer group names without horizontal scrolling. `expectCompactGroup` in `e2e/courses.spec.ts` measures actual rendered widths and text alignment.

The notebook Students status uses a circled check for active students and a circled minus for inactive students. Verify localized accessible image names and tooltips in English and Arabic. Desktop icons are centered in the status column. On compact screens check that the icon shares the name row and there is no standalone status row.

Verify an active and an inactive unassigned student appear in the full administrator list with localized Unassigned, edit and save without an assignment, then assign an approved active teacher. Existing inactive or provisional teacher assignments remain selectable for profile edits but cannot be newly assigned. Verify teachers can find the active unassigned student and open the inactive student's profile. Apply `neon/009-unassigned-students.sql` to disposable databases.

Staff phone displays in Students, Student information and Administrator register use isolated LTR dial links. Use synthetic Syrian mobile numbers with unspaced and mixed-spacing inputs. Check `09XX XXX XXX` and `+963 9XX XXX XXX` in English and Arabic on desktop and phones. Verify leading zeros, bare international and explicit +/00 dial targets, missing numbers and invalid values. Edits, filters and sorting use the stored values.

In **Students**, select a course and verify the **WhatsApp** icon opens the exact `wa.me` target for an unsaved synthetic number. Check its localized accessible label and 44px tap target. Verify the icon sits alongside the separate dial link in English and Arabic at 320/360/390/430px and 1280/1624px. The browser test intercepts the synthetic destination. Native contact imports and WhatsApp handoff require a physical device.

**Export students** is a 44px download icon with a localized accessible name and tooltip. Check its CSV, Excel and Contacts options, keyboard focus and Escape, and menu bounds at desktop and 320/360/390/430px in English and Arabic. Export, Sort and Filter should share a row, with a readable Students heading. Search to hide records, then inspect all three downloaded files for the accessible active course roster. CSV and Excel include missing numbers, localize headers, preserve Arabic names and show the assigned group name and leave unassigned students blank. Check CSV quoting and formula protection and Excel text phone cells. Contacts includes only usable phone numbers and reports how many were skipped. Check that a course with zero usable numbers still allows spreadsheet exports and that All students has no export.

Open Student information at 320/390/430px in English and Arabic. The full name, group pill and 44px WhatsApp action share the first row. The pill contains only the assigned name and appears only for assigned students. WhatsApp sits at the left edge in Arabic and the right edge in English. The dial link, location pin, birth-year cake and course share the second row for short values. Check that long details and extra courses fit without horizontal scrolling and Add note is reachable before the history rows. `e2e/table-pages.spec.ts` checks row geometry and the separate dial and WhatsApp targets with synthetic records.

Open a student at 1624px, 1920px and 2560px in English and Arabic. Course results and attendance totals precede individual records, and notes sit alongside the summary. Check that Back and Edit student remain reachable and that the summary is readable on a 560px-high viewport. Expand Attendance history to verify the date sort, filters and empty state.

In Student information, verify that All students and a directly opened closed course start with Attendance history collapsed. A selected open course starts expanded. Give a synthetic student both current and withdrawn enrollments, including a closed course, a saved zero, a missing score and an overridden result. Check each course's saved scores, attendance rate and effective result before expanding the records. Verify the results remain readable at 320/390px in English and Arabic and that Teacher accounts do not see grades.

At 320, 360, 390 and 430px and on desktop, check that the pencil and Refresh icons share the **Student information** heading row in English and Arabic. Both have localized accessible names and tooltips and 44px targets. Check that Refresh reloads the current profile and Edit opens the administrator's separate editor or the Teacher's inline form. Take attendance and Add note have distinct icons beside their section headings.

On desktop, Back remains in the profile header. At 700px and narrower, the mobile top app bar has a single Back arrow at its leading edge. It points left in English and right in Arabic, has a localized destination label and a 48px touch target. Activate it to return to the same roster and restore focus to the student name. Check the course and profile menu still fit at narrow widths.

Open a student profile while viewing a course where the student never enrolled or withdrew. Check the prominent warning names that course and any historical attendance still appears. An active enrollment shows the profile without a warning. Use **General info** in the app bar to clear the course and keep the same student open, with their group name and attendance across accessible courses. Verify reload, the saved course default, and the return path from Manage students. Check the button fits with both long course names and numbered badges at 320px in English and Arabic.

In notebook Students, verify Birth year is absent from the table and its sort and filter options. Check that a saved URL with a birth-year filter still shows the roster and that Student information displays the saved year. Verify the group name and expandable courses share the bottom row at 320/390/430px in English and Arabic without overflow.
