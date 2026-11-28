# Tagged notes

## Sub-features

Student profile notes support Arabic text and optional normalized comma-separated tags.

## How to get to it (user POV)

Open the student's profile from **Students** or **Attendance**. Under **Student notes**, choose **Add note**, enter the note and choose **Save note**. The note uses the selected session date. Blank tags use the default attendance tag. Administrators can review original note events in **Profile → Settings → History & corrections**.

## Driving it with Playwright

The synthetic authenticated notebook scenario saves Arabic text and tags on ليلى's profile independently of attendance. Verify note text stays off Attendance and the Students list. Open student profiles to check isolation, dates, tags and the effect of a correction after reload. The scenario writes `.artifacts/verification/notebook.png`. A separate scenario verifies a legacy Notes bookmark redirects to Attendance, then checks the date and student on the saved event and reads the note on the profile after reload. The phone scenario saves and opens a note in Arabic at 320px and checks notebook layouts at 390px and in landscape.

## Gotchas

Notes remain student-scoped across courses. React renders the note as text and the API validates the payload. Tags normalize to lowercase, blank notes are rejected, and corrections hide the effective note while preserving its original History record. Legacy Notes bookmarks open Attendance.
