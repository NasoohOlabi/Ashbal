# Homework

## J45 · Save or correct a day

Open Today’s homework or **My homework** with the existing Student sign-in. Choose the active course and day. Daily and Ramadan prayers each offer Mosque, Alone, Group and Late. Use Group for an on-time congregation outside the mosque. Use Late after the prayer time, regardless of place. Enter a number with either Arabic or Western digits. The optional note accepts 500 characters and is visible in the report to the student and authorized reviewing staff.

Use the kindness slider to choose 1–10. The expressive star responds when you choose a value. Reduced motion displays the still character at the selected mark. Each response has a guidance control that opens the instructions for that question. Save day shows the static percentage and course points. Open an earlier day to edit its answers or note. Leaving the view keeps edits in memory for the active account. An interrupted save offers Retry with the same request ID. Reloading after acknowledgement reads the saved report.

Last 7 days shows a weighted grade, coverage and homework points. Group standings shares official totals within the current course group. Choose the metric and date range. Up to three leading students appear in a vertical chart. The remaining members appear in the rankings table. My points includes the student's personal homework credit. Points-disabled courses retain the homework grade.

## J46 · Review reports

Open the activity bell or **Review homework**. Reading only acknowledges the observed report revision. Confirm an individual row using its checkmark, or choose **Confirm selected** to confirm visible selected rows together. A failed or stale row can be refreshed independently. Open Homework from the book with a checkmark in Student information or from Course sections (Tasks on phones). The Points page also has a Homework tab. Open the student or course Homework page to inspect the date window and compare reported and official scores. In the report select one or more answers to remove, or remove those answers and confirm the rest. The family sees the resulting score and editable fields. The activity bell and standings omit notes and answers.

## J47 · Publish and revise a program

The assistant sits beside workspace navigation on desktop and in Android landscape, and above it in phone portrait. The [homework browser tests](../../e2e/homework.spec.ts) verify that navigation clears the dialog and that the composer is reachable after either launch in English and Arabic.

Online administrators with write access can open **Points → Homework → Create homework** even when there are no records. This opens **Homework → Programs**. Choose **Create with assistant** or preview a template and select **Use template**. Both actions open an editable, unsent draft with the selected course name when available. Back returns to the Homework tab in Points.

Review the rubric, schedule, audience, cap and examples before confirming. Programs and assignments have separate identities, and reports keep the rubric used when they started. The administrator can pause a schedule from Programs while the assistant is unavailable.

## Verification

The [assistant tool validation test](../../rust-agent/src/model.rs) checks that the preview accepts a populated candidate and rejects extra fields outside it. The homework service validates the rubric and schedule before saving a proposal.

The [section spacing checks](../../e2e/points.spec.ts) cover all four Points tabs and all six course links in both languages, including the compact controls at 320px. The [browser journeys](../../e2e/homework.spec.ts) use synthetic activity in Arabic and English on desktop, 320px portrait and 800 × 360 Android landscape. The [Rust tests](../../rust-sync/src/homework/tests.rs) exercise validation, grading, decisions, separate credit projections and authorized reads against disposable PostgreSQL. [Product specification](../homework/spec.md).
