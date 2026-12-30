# Homework

## J45 · Save or correct a day

The student course picker shows only active enrollments, even when a past course was the saved default. Switch courses to see that course’s attendance and homework. If homework fails to load, use **Refresh** on My attendance to retry both attendance and homework.

Changing courses in **My homework** clears the previous assignment from the URL. Select **My attendance** to return to the course just selected, even if a different course is the default.

On **My attendance**, tap the homework row between the suggested page and points. **Start today’s homework** shows the course name. Only assignments due in the selected course have shortcuts. My homework stays visible and disabled when the selected course has no assignments. Existing assignments remain accessible through navigation even when nothing is due today. When points are off, My points is disabled and the overview shows no page suggestion. Check both states in `e2e/roles.spec.ts` and switch courses in `e2e/homework.spec.ts`.

Use the date picker beside **My homework** or select a day in the single-row week. **Last 7 days** shows grades. Selecting a date in that strip returns to **Day**. **Group standings** appears when enabled. Daily and Ramadan prayers each offer Mosque, Alone, Group and Late. Use Group for an on-time congregation outside the mosque. Use Late after the prayer time, regardless of place. Enter a number with either Arabic or Western digits. The optional note accepts 500 characters and is visible in the report to the student and authorized reviewing staff.

After Fajr, choose **Save draft**. The private online draft and optional note reopen on other devices for the same student, assignment and day. Cancel reverts unsaved edits. Repeat after more prayers. Only **Save day** on a complete form creates a report and removes the draft. A stale copy requires comparison before saving again. For a reminder, enable notifications in Messages. From 9 PM Damascus time the service attempts one generic push per active subscribed browser with an unfinished draft for today. Tapping the reminder opens My homework. A completed day needs no reminder.

Tap, drag or use the keyboard to choose 1–10 on the kindness slider. Before selection, two stars mark the ends and a hand demonstrates the gesture once without recording a score. A single star follows the selected mark. Reduced motion displays the still character at the selected mark. Each response has a guidance control that opens the instructions for that question. Save day shows the static percentage and course points. Open an earlier day to edit its answers or note. Leaving the view keeps edits in memory for the active account. An interrupted save offers Retry with the same request ID. Reloading after acknowledgement reads the saved report.

Last 7 days shows a weighted grade, coverage and homework points. Group standings shares official totals within the current course group. Choose the metric and date range. Up to three leading students appear in a vertical chart. The remaining members appear in the rankings table. My points includes the student's personal homework credit. In `e2e/roles.spec.ts`, check that My homework appears once in student navigation, the Homework points tab remains available and four categories fill two equal columns under the total in English and Arabic. Offline summaries retain three categories in one row. Points-disabled courses retain the homework grade.

## J46 · Review reports

Open **Points → Homework** for the selected course. **Review homework** in the activity bell opens this tab for the selected course. Switching courses clears the previous group and submission. **Awaiting review** comes first. Confirming a report moves it to **Reviewed** with its official grade and available points. Undo returns it to the queue. Open a reviewed row for corrections. Each section pages independently and counts the visible reports, with a plus sign when more are available. Search by student or use **Filter options** for group, status, report type and dates. **Sort options** orders each section’s current page by student, date or displayed grade. Course summary has its own sorting and date range controls.

Reading only acknowledges the observed report revision. Confirm an individual row using its checkmark, or choose **Confirm selected** to confirm visible selected rows together. A failed or stale row can be refreshed independently. Open Homework from the book with a checkmark in Student information or from Course sections (Tasks on phones). Open the student or course Homework page to inspect the date window and compare reported and official scores. In the report select one or more answers to remove, or remove those answers and confirm the rest. The family sees the resulting score and editable fields. The activity bell and standings omit notes and answers.

## J47 · Draft, publish and revise an assignment

The assistant sits beside workspace navigation on desktop and in Android landscape, and above it in phone portrait. The [homework browser tests](../../e2e/homework.spec.ts) verify that navigation clears the dialog and that the composer is reachable after either launch in English and Arabic.

Online administrators with write access can open **Points → Homework** and select the **+** button named **Create homework** even when there are no records. This opens **Homework → Manage assignments**. Choose the **Create with assistant** icon beside the page title or preview a template and select **Use template**. Both actions open an editable, unsent message with the selected course name when available. Back returns to the Homework tab in Points.

After the assistant saves the form, close the conversation and find the **Draft** card under **Saved forms**. Preview the form, then choose **Publish assignment**. Select an open course, all its students or one group, and a daily or one-time schedule. Review the audience count and dates before choosing **Publish to students**. Students can open and complete the form in **My homework** on an eligible scheduled day. Use the assistant for selected individuals, specific weekdays, and effective-dated changes to an existing schedule.

Course-wide publication reaches actively enrolled students. Check the enrollment count before publishing. Published assignment cards show the course, audience, dates and status. Select the published card anywhere outside its controls to preview the form and scoring. Use the pause icon beside the description, then confirm or cancel. Paused schedules stay visible. Expand **Archived homework** below Templates to inspect archived schedules and saved forms. Changes to grading instructions save to the form draft. Schedule those changes with the assistant before they apply to an existing assignment. Reports keep the version used when they started.

## Verification

The [assistant tool validation test](../../rust-agent/src/model.rs) checks that the preview accepts a populated candidate and rejects extra fields outside it. The homework service validates the rubric and schedule before saving a proposal.

The [section spacing checks](../../e2e/points.spec.ts) cover all four Points tabs and all six course links in both languages, including the compact controls at 320px. The [browser journeys](../../e2e/homework.spec.ts) use synthetic activity in Arabic and English on desktop, 320px portrait and 800 × 360 Android landscape. The [Rust tests](../../rust-sync/src/homework/tests.rs) exercise validation, grading, decisions, separate credit projections and authorized reads against disposable PostgreSQL. [Product specification](../homework/spec.md).
